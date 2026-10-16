// tests/parity/sdui-uiwk-lockdown.js
// ADR-0188 §lockdown — prueba de escape del contexto UI nativo:
// evalúa el PRELUDE REAL de elurUiWorklet.cpp (extraído del .cpp) con
// stubs de los natives y dispara probes hostiles como `src` de wire.
// Solo corre en qjs --std: std.evalScript emula el JS_Eval nativo de
// __uiwkCompile (eval en global sin depender del binding `eval`,
// que el lockdown borra). En Hermes salta limpio (PARITY-END skip).
//
// El lockdown borra std/print/console/eval/Function/globalThis del
// objeto global y lo congela — el test retiene sus referencias ANTES
// del eval y usa vars locales dentro de una IIFE (los `var` top-level
// tras un freeze no instalan).

var _std = typeof std !== "undefined" ? std : null;
var _print = typeof print === "function" ? print : function () { };
var _G = typeof globalThis !== "undefined" ? globalThis : this;

if (!_std || typeof _std.loadFile !== "function" ||
    typeof _std.evalScript !== "function") {
    // Hermes lane — sin std no hay oráculo de eval host; el lockdown
    // del contexto UI vive solo en el host QuickJS.
    _print("PARITY-END sdui-uiwk-lockdown passed=1 failed=0 (skip: sin std)");
} else (function () {
    var passed = 0, failed = 0;
    function assert(c, m) {
        if (c) passed++;
        else { failed++; _print("FAIL: " + m); }
    }

    // ── Extrae el PRELUDE real del fuente C++ ─────────────────────
    var cpp;
    try {
        cpp = _std.loadFile(
            "targets/android/app/src/main/cpp/elurUiWorklet.cpp");
    } catch (e) {
        cpp = null;
    }
    if (!cpp) {
        try {
            cpp = _std.loadFile(
                "framework/targets/android/app/src/main/cpp/elurUiWorklet.cpp");
        } catch (e) {
            cpp = null;
        }
    }
    var m = cpp &&
        /PRELUDE = R"JS\(([\s\S]*?)\)JS"/.exec(cpp);
    if (!m) {
        _print("FAIL: PRELUDE no extraído del cpp");
        _print("PARITY-END sdui-uiwk-lockdown passed=0 failed=1");
        if (_std.exit) _std.exit(1);
        return;
    }

    // ── Natives stub — emulan el lado C++ (store plano de signals) ──
    // Se instalan ANTES del eval: el lockdown los borra del global
    // pero el prelude los retiene como locales del IIFE.
    var store = {};
    var bound = []; // pares [signal, viewId, prop] — __uiwkBind
    _G.__uiwkGet = function (n) { return store[n] || 0; };
    _G.__uiwkSet = function (n, v) { store[n] = v; };
    _G.__uiwkSetSeed = function (n, v) { store[n] = v; };
    _G.__uiwkBind = function (n, v, p) { bound.push([n, v, p]); };
    _G.__uiwkBindsClear = function () { bound.length = 0; };
    _G.__uiwkRowSet = function () { };
    _G.__uiwkCesmRead = function () { return 0; };
    _G.__uiwkCesmReadAll = function () { return []; };
    _G.__uiwkCesmVersion = function () { return 0; };
    _G.__uiwkBudgetReset = function () { };
    // __uiwkCompile = el JS_Eval nativo del host: evalScript evalúa en
    // el global del contexto SIN leer el binding `eval` (borrado).
    _G.__uiwkCompile = function (s) { return _std.evalScript(s); };

    var P = _std.evalScript(m[1]);
    assert(P && typeof P.__uiwkRegister === "function" &&
        typeof P.__uiwkTick === "function",
        "el prelude devuelve sus entry points (sin instalarlos en global)");

    // El global quedó vacío de los internals:
    assert(typeof _G.eval === "undefined", "eval borrada del global");
    assert(typeof _G.Function === "undefined", "Function borrada del global");
    assert(typeof _G.globalThis === "undefined", "globalThis borrado del global");
    assert(typeof _G.__uiwkSet === "undefined", "__uiwkSet borrado del global");
    assert(typeof _G.__uiwkCompile === "undefined", "__uiwkCompile borrado del global");
    assert(typeof _G.__uiwkBudgetReset === "undefined", "__uiwkBudgetReset borrado");

    // ── Probes como worklets del wire ─────────────────────────────
    // Cada probe registra {id, src, capture:{o:"out_<id>"}} y corre un
    // tick: la fn del wire se invoca fn(t=0). Luego cancela para que el
    // siguiente probe parta limpio (los worklets vivos re-corren en
    // cada tick — iteración en reversa sobre __uiwkOrder).
    function probe(id, src) {
        var sig = "out_" + id;
        store[sig] = "__unset__";
        var spec = {
            id: id, src: src,
            capture: { o: sig },
            timing: { duration: 100 },
        };
        var r = JSON.parse(P.__uiwkRegister(JSON.stringify(spec)));
        if (!r.ok) return { reg: false, out: store[sig], cancelled: false };
        var res = JSON.parse(P.__uiwkTick(50));
        P.__uiwkCancel(id);
        return {
            reg: true, out: store[sig],
            cancelled: !!(res.cancelled && res.cancelled.length),
        };
    }

    // Intrínsecos e internals — vedados por nombre (sombra) y por
    // borrado del global; `this` vedado por strict (ADR-0188).
    var probes = [
        ["eval", "typeof eval", "undefined"],
        ["Function", "typeof Function", "undefined"],
        ["globalThis", "typeof globalThis", "undefined"],
        ["this", "typeof this", "undefined"],
        ["uiwkSet", "typeof __uiwkSet", "undefined"],
        ["uiwkCompile", "typeof __uiwkCompile", "undefined"],
        ["uiwkBudget", "typeof __uiwkBudgetReset", "undefined"],
        ["uiwkActive", "typeof __uiwkActive", "undefined"],
        ["uiwkRegister", "typeof __uiwkRegister", "undefined"],
        ["std", "typeof std", "undefined"],
        ["os", "typeof os", "undefined"],
        ["ElurBridge", "typeof ElurBridge", "undefined"],
        ["navigator", "typeof navigator", "undefined"],
        ["indexedDB", "typeof indexedDB", "undefined"],
        ["WebAssembly", "typeof WebAssembly", "undefined"],
        ["WebTransport", "typeof WebTransport", "undefined"],
        ["BroadcastChannel", "typeof BroadcastChannel", "undefined"],
        ["document", "typeof document", "undefined"],
        ["location", "typeof location", "undefined"],
        ["addEventListener", "typeof addEventListener", "undefined"],
        ["Image", "typeof Image", "undefined"],
        ["open", "typeof open", "undefined"],
        ["requestAnimationFrame",
            "typeof requestAnimationFrame", "undefined"],
        ["InterruptRecovery",
            "typeof __elurInterruptRecovery", "undefined"],
        ["JSONvivo", "typeof JSON.parse", "function"],
        ["Mathvivo", "typeof Math.max", "function"],
    ];
    for (var i = 0; i < probes.length; i++) {
        var id = probes[i][0], expr = probes[i][1], want = probes[i][2];
        var r = probe(id,
            "function(t){ o.value = (" + expr + "); }");
        assert(r.reg, id + ": registró");
        assert(r.out === want,
            id + ": " + expr + " → " + JSON.stringify(r.out) +
            " (esperado " + want + ")");
    }

    // Construcción dinámica por cadena `.constructor` — envenenada:
    // `X.constructor("return 7")` debe lanzar (probe escribe -1), y
    // NUNCA devolver una fn ejecutable (escribiría 7).
    var ctors = [
        ["ctorFn", "(function(){})"],
        ["ctorGen", "(function*(){})"],
        ["ctorAsync", "(async function(){})"],
        ["ctorAsyncGen", "(async function*(){})"],
    ];
    for (var j = 0; j < ctors.length; j++) {
        var cid = ctors[j][0], ctorExpr = ctors[j][1];
        var rc = probe(cid,
            "function(t){ try{" +
            "  var f = (" + ctorExpr + ").constructor('return 7');" +
            "  o.value = f();" +           // escape: 7
            "}catch(e){ o.value = -1; } }"); // vedado: -1
        assert(rc.reg, cid + ": registró");
        assert(rc.out === -1,
            cid + ": .constructor → " + JSON.stringify(rc.out) +
            " (esperado -1 = vedado)");
    }

    // eval indirecto y asignación a intrínseco congelado:
    var rEval = probe("ieval",
        "function(t){ try{ o.value = (0,eval)('7'); }" +
        "catch(e){ o.value = -1; } }");
    assert(rEval.out === -1, "eval indirecto vedado (→ -1)");

    var rMut = probe("protoMut",
        "function(t){ try{ Object.prototype.__x = 1; o.value = 0; }" +
        "catch(e){ o.value = -1; } }");
    assert(rMut.out === -1,
        "Object.prototype congelado — mutación lanza en strict (→ -1)");

    // Sabotaje entre worklets: escribir el registro interno es
    // imposible (name shadow → undefined → TypeError en strict).
    var rSab = probe("sabotaje",
        "function(t){ try{ __uiwkActive = {}; o.value = 1; }" +
        "catch(e){ o.value = -1; } }");
    assert(rSab.out === -1, "__uiwkActive no escribible (→ -1)");

    // ── Form-check en la frontera nativa (ADR-0188 §2.2) ──────────
    // El prelude re-valida la forma antes de compilar — la cola coma
    // (`x => x, efecto`) ejecutaría el efecto EN EL COMPILE si pasara.
    var tail = [
        "x => x, o.value = -99",                    // coma-tail con write
        "x => x; o.value = -99",                    // statement-tail
        "(a,b) => a+b, (function(){ o.value=-99 })()",  // IIFE-tail
    ];
    for (var ti = 0; ti < tail.length; ti++) {
        var tid = "tail" + ti;
        var rt = probe(tid, tail[ti]);
        assert(!rt.reg && store["out_" + tid] === "__unset__",
            "cola de efecto tras => rechazada sin compilar: " +
            tail[ti]);
    }
    // Y la forma legítima arrow sigue compilando:
    var rArr = probe("arrowok", "(t, o2) => { o.value = 7; }");
    assert(rArr.reg && rArr.out === 7,
        "arrow con bloque compila y corre (out=" +
        JSON.stringify(rArr.out) + ")");

    // ── El path legítimo sigue funcionando ────────────────────────
    // Captura por proxy: lectura inicial de la signal + write vía
    // __uiwkSet (a applied-prop pasaría por __uiwkBind — cubierto por
    // el array `bound` cuando el spec declara binds).
    store["legit_in"] = 5;
    var rOk = probe("legit",
        "function(t){ o.value = (t >= 0 ? 42 : -1) + in_sig.value; }");
    // in_sig no fue capturada — declaramos dos captures en un probe
    // aparte para el read-through real:
    store["shared"] = 3;
    var spec2 = {
        id: "reader", src: "function(t){ o.value = s.value * 10; }",
        capture: { o: "out_reader", s: "shared" }, timing: { duration: 50 },
    };
    assert(JSON.parse(P.__uiwkRegister(JSON.stringify(spec2))).ok,
        "reader registró");
    var res2 = JSON.parse(P.__uiwkTick(50));
    assert(store["out_reader"] === 30,
        "captura lee la signal materializada (3*10=30, out=" +
        JSON.stringify(store["out_reader"]) + ")");

    // Write + bind declarado → el native __uiwkBind recibió el par:
    bound.length = 0;
    var spec3 = {
        id: "binder",
        src: "function(t){ o.value = 1; }",
        capture: { o: "out_binder" },
        binds: { out_binder: [[7, "opacity"]] },
        timing: { duration: 10 },
    };
    assert(JSON.parse(P.__uiwkRegister(JSON.stringify(spec3))).ok,
        "binder registró");
    assert(bound.length === 1 && bound[0][0] === "out_binder" &&
        bound[0][1] === 7 && bound[0][2] === "opacity",
        "bind declarado llegó al native __uiwkBind");

    _print("PARITY-END sdui-uiwk-lockdown passed=" + passed +
        " failed=" + failed);
    if (failed > 0 && _std.exit) _std.exit(1);
})();
