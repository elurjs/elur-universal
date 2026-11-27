// test-sdui-lower-quickjs.js
// QuickJS/Hermes parity: lowering SDUI → IRDocument (ADR-0182) — when
// baja a display ligado a computed derivado; mount por createReconciler;
// toggle de signal → update-style display. DOM-free: collecta ops.
//
// Corre con: qjs --std -I elurSignals.js -I elurReconciler.js -I elurSdui.js tests/parity/sdui-lower.js

var passed = 0;
var failed = 0;

function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

function flush() {
    return Promise.resolve().then(function () { }).then(function () { })
        .then(function () { }).then(function () { });
}

function lastDisplays(ops) {
    var last = {};
    ops.forEach(function (o) {
        if (o.op === "update-style" && o.style && o.style.display !== undefined) {
            last[o.id] = o.style.display;
        }
    });
    var out = [];
    for (var k in last) out.push(last[k]);
    return out;
}

var env = {
    sdui: SDUI_VERSION,
    signals: { granted: false },
    doc: {
        root: {
            type: "column",
            children: [
                {
                    when: { not: { ref: "granted" } },
                    then: { type: "button", props: { label: "Ubicación" } },
                },
                {
                    when: { ref: "granted" },
                    then: { type: "text", text: { expr: { concat: ["ok:", { ref: "granted" }] } } },
                },
            ],
        },
    },
};

var v = validateEnvelope(env);
assert(v.ok === true, "envelope válido (diags=" + JSON.stringify(v.diagnostics) + ")");

var mounted = mountEnvelope(env, {});
assert(mounted.document.root.type === "column", "root column tras lower");
assert(mounted.document.root.children.length === 2, "dos ramas montadas");

var ops = [];
createReconciler({
    ir: mounted.document,
    signals: mounted.signals,
    emit: function (op) { ops.push(op); },
});

var d0 = lastDisplays(ops);
assert(d0.join(",") === "flex,none", "mount: granted=false → then visible, segunda oculta (tiene " + d0.join(",") + ")");

mounted.signals.granted.value = true;
flush().then(function () {
    var d1 = lastDisplays(ops);
    assert(d1.join(",") === "none,flex", "toggle granted → ramas invierten (tiene " + d1.join(",") + ")");
    var dels = ops.filter(function (o) { return o.op === "delete-node"; });
    assert(dels.length === 0, "ocultar no destruye nodos");

    // versión distinta → rechazo estricto
    var threw = false;
    try { mountEnvelope({ sdui: 999, doc: { root: { type: "text" } } }, {}); }
    catch (e) { threw = true; }
    assert(threw, "sdui mismatch → throw antes del reconciler");

    // Lista rica → set-list-template/set-list-items (campos → bindings
    // signal por nombre de campo; la plantilla baja recursiva).
    var envList = {
        sdui: SDUI_VERSION,
        signals: {
            puertos: [
                { id: "cor", nombre: "A Coruña" },
                { id: "vgo", nombre: "Vigo" },
            ]
        },
        doc: {
            root: {
                type: "list",
                style: { height: 100 },
                list: {
                    items: { expr: { ref: "puertos" } },
                    fields: ["id", "nombre"],
                    renderItem: {
                        type: "row", children: [
                            { type: "text", text: { expr: { ref: "nombre" } } },
                        ]
                    },
                },
            }
        },
    };
    var mv = validateEnvelope(envList);
    assert(mv.ok === true, "envelope lista válido (diags=" +
        JSON.stringify(mv.diagnostics) + ")");
    var mm = mountEnvelope(envList, {});
    var lops = [];
    createReconciler({
        ir: mm.document,
        signals: mm.signals,
        emit: function (op) { lops.push(op); },
        nativeList: true,
    });
    var tpl = lops.filter(function (o) { return o.op === "set-list-template"; });
    var it = lops.filter(function (o) { return o.op === "set-list-items"; });
    assert(tpl.length === 1, "set-list-template emitido (" + lops.map(function (o) { return o.op; }).join(",") + ")");
    assert(it.length === 1 && it[0].items.length === 2, "set-list-items 2 items");
    if (tpl.length === 1) {
        var rt = tpl[0].template;
        assert(rt && rt.type === "row" && rt.children.length === 1,
            "template row con 1 hijo");
        var tb = rt && rt.children[0] && rt.children[0].text;
        assert(tb && tb.binding && tb.binding.signal === "nombre",
            "campo nombre → binding signal (tiene " + JSON.stringify(tb) + ")");
    }
    // ref de campo en el template NO es ref de envelope — el mount no
    // puede quejarse de `nombre` como señal no declarada.
    var bad = {
        sdui: SDUI_VERSION,
        signals: { items: [] },
        doc: {
            root: {
                type: "list",
                list: {
                    items: { expr: { ref: "items" } },
                    fields: ["x"],
                    renderItem: {
                        type: "row", children: [
                            { type: "text", text: { expr: { ref: "x" } } },
                            { when: { ref: "x" }, then: { type: "text", text: "no" } },
                        ]
                    },
                },
            }
        },
    };
    var bv = validateEnvelope(bad);
    assert(bv.ok === true, "refs de campo no son refs de envelope");
    var mErr = null;
    try { mountEnvelope(bad, {}); }
    catch (e) { mErr = e; }
    var md = (mErr && mErr.diagnostics) || [];
    assert(mErr !== null && md.some(function (d) {
        return d.rule === "sdui.template.wrapper";
    }), "when dentro de fila → SduiError sdui.template.wrapper (tiene " +
    JSON.stringify(md.map(function (d) { return d.rule; })) + ")");

    // Worklets como dato (ADR-0165): doc.worklets con spec serializable
    // {src, capture} — marcadores por nombre resuelven a Worklet.
    var envWk = {
        sdui: SDUI_VERSION,
        signals: { off: 0, rows: [{ id: "a", nombre: "x" }] },
        doc: {
            worklets: {
                parallax: {
                    src: "function(y) { headerY.value = -y * 0.35; }",
                    capture: { headerY: "off" },
                },
            },
            transitions: { zoom: { duration: 220, easing: "ease-out" } },
            root: {
                type: "list",
                id: "L",
                list: {
                    items: { expr: { ref: "rows" } },
                    fields: ["id", "nombre"],
                    scrollFx: { worklet: "parallax" },
                    renderItem: { type: "text", text: { expr: { ref: "nombre" } } },
                },
            },
        },
    };
    var vw = validateEnvelope(envWk);
    assert(vw.ok === true, "envelope con worklets+transitions válido (diags=" +
        JSON.stringify(vw.diagnostics) + ")");
    var mw = mountEnvelope(envWk, {});
    assert(mw.document.root.list.scrollFx !== undefined &&
        mw.document.root.list.scrollFx.__isWorklet === true,
        "scrollFx:{worklet} → Worklet materializado");
    var rts = resolveTransitionSpec({ kind: "custom", name: "zoom" });
    assert(rts !== undefined && rts.kind === "custom" &&
        rts.def !== undefined && rts.def.duration === 220,
        "transición registrada — resolveTransitionSpec devuelve def");
    // la fn evaluada liga capturas por nombre libre (mismo contrato
    // que el contexto UI): invocarla escribe la signal del envelope.
    mw.document.root.list.scrollFx.fn(100);
    assert(mw.signals.off.value === -35,
        "worklet.fn liga capturas (off=" + mw.signals.off.value + ")");

    // nombre desconocido → sdui.worklet.unknown (rechazo)
    var badWk = {
        sdui: SDUI_VERSION,
        doc: {
            root: {
                type: "list",
                list: {
                    items: { expr: { ref: "rows" } },
                    scrollFx: "ghost",
                    renderItem: { type: "text", text: "x" },
                },
            },
        },
        signals: { rows: [] },
    };
    var vBad = validateEnvelope(badWk);
    assert(vBad.ok === false && vBad.diagnostics.some(function (d) {
        return d.rule === "sdui.worklet.unknown";
    }), "worklet desconocido → sdui.worklet.unknown");

    // nav con transition → el callback recibe el spec custom
    var navCalls = [];
    var navCtx = {
        signals: {},
        nav: function (p, params, opts) { navCalls.push([p, opts]); },
        warn: function () { },
    };
    runIntents([{ nav: { path: "/x", transition: "zoom" } }], navCtx)
        .then(function () {
            assert(navCalls.length === 1 &&
                navCalls[0][1] !== undefined &&
                navCalls[0][1].transition !== undefined &&
                navCalls[0][1].transition.kind === "custom" &&
                navCalls[0][1].transition.name === "zoom",
                "nav.transition → opts.transition custom/zoom");

            // ADR-0218: montajes live sucesivos producen handlers con prefijo
            // distinto (sin colisión en registry compartido de ScreenHost).
            var btnEnv = {
                sdui: SDUI_VERSION,
                signals: { n: 0 },
                doc: {
                    root: {
                        type: "button",
                        props: { label: "Sumar" },
                        events: { press: { do: [{ set: "n", value: 1 }] } },
                        children: [{ type: "text", text: "Sumar" }],
                    },
                },
            };
            var mLiveA = mountEnvelope(btnEnv, {});
            var mLiveB = mountEnvelope(btnEnv, {});
            var hA = Object.keys(mLiveA.handlers)[0];
            var hB = Object.keys(mLiveB.handlers)[0];
            assert(Boolean(hA && hB && hA !== hB),
                "montajes live generan nombres de handler disjuntos (" + hA + " vs " + hB + ")");
            assert(Array.isArray(EXPR_OPS) && EXPR_OPS.length === 37,
                "EXPR_OPS expone las 37 operaciones del AST");

            // ADR-0226: propagación de flex en when+else, validación props.text/kebab y onEmit
            var respEnv = {
                sdui: SDUI_VERSION,
                signals: { vw: 390 },
                doc: {
                    root: {
                        when: { gte: [{ ref: "vw" }, 840] },
                        then: { type: "row", style: { flex: 1 }, children: [{ type: "text", text: "wide" }] },
                        else: { type: "scroll-view", style: { flex: 1 }, children: [{ type: "text", text: "compact" }] },
                    },
                },
            };
            var mResp = mountEnvelope(respEnv, {});
            assert(mResp.document.root.style && mResp.document.root.style.flex === 1,
                "when+else propaga flex:1 al wrapper (ADR-0226)");

            var badPropText = validateEnvelope({
                sdui: SDUI_VERSION,
                doc: { root: { type: "text", props: { text: "mal" } } },
            });
            assert(badPropText.ok === false && badPropText.diagnostics.some(function (d) {
                return d.rule === "sdui.prop.text";
            }), "props.text rechazado con sdui.prop.text");

            var badKebab = validateEnvelope({
                sdui: SDUI_VERSION,
                doc: { root: { type: "column", style: { "background-color": "#000" } } },
            });
            assert(badKebab.ok === false && badKebab.diagnostics.some(function (d) {
                return d.rule === "sdui.style.kebab";
            }), "kebab-case en style rechazado con sdui.style.kebab");

            var emittedFallback = [];
            return runIntents([{ emit: "pulse.playback.toggle", args: { track: { lit: 2 } } }], {
                signals: {},
                onEmit: function (name, a) { emittedFallback.push([name, a]); },
                warn: function () { },
            }).then(function () {
                assert(emittedFallback.length === 1 &&
                    emittedFallback[0][0] === "pulse.playback.toggle" &&
                    emittedFallback[0][1].track === 2,
                    "onEmit captura acciones no declaradas en actions (ADR-0226)");
                console.log("PARITY-END sdui-lower passed=" + passed + " failed=" + failed);
                if (failed > 0) { throw new Error("parity failed"); }
            });
        });
});
