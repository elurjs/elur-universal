// Benchmarks DOM-free del pipeline (V18/ADR-0052) — corren en qjs y
// hermes con las mismas seeds y tamaños: la cifra es reproducible.
// Reloj: Date.now() (presente en ambos motores); cada workload hace
// ITER iteraciones internas para que el coste por op supere la
// resolución del reloj. Salida: BENCH-RESULT <name> iter=N
// total_ms=X us_per_op=Y ops=Z — parseado por cli/run-bench.mjs.
//
// Cobertura del recorrido DOM-free:
//   diff     — reconciler keyed (treap implícito, ADR-0039)
//   encode   — Display List binario ABI v6 (ADR-0050/0054)
//   envelope — parseEnvelope (ADR-0047)
//   router   — matchUrl sobre rutas compiladas
//   natlist  — path de datos ADR-0054 (nativeList cap): mismo diff
//              keyed pero ops a nivel item (splice/move/update), sin
//              ops por subárbol de views

var SEED = 0x9e3779b9;
function prng() { // xorshift32 determinista — mismo corpus en cada run
    SEED ^= SEED << 13; SEED >>>= 0;
    SEED ^= SEED >>> 17;
    SEED ^= SEED << 5; SEED >>>= 0;
    return SEED / 4294967296;
}

function now() { return Date.now(); }

// U14 — métricas honestas: `us_per_item` es coste por ítem procesado
// por el workload (iter×N); `us_per_op` es coste por DisplayOp emitida.
// Eran la misma etiqueta antes — dividir por iter*N y llamarlo "por op"
// ocultaba cuánto trabajo realmente produce el diff.
// WARMUP: las corridas de calentamiento se emiten con sufijo -warmup —
// conservadas en raw pero fuera de los agregados del reporte.
var WARMUP = false;
function emit(name, iter, totalMs, items, emittedOps) {
    var n = WARMUP ? name + "-warmup" : name;
    var usItem = items > 0 ? (totalMs * 1000) / items : 0;
    var usOp = emittedOps > 0 ? (totalMs * 1000) / emittedOps : 0;
    console.log("BENCH-RESULT " + n +
        " iter=" + iter +
        " total_ms=" + totalMs.toFixed(2) +
        " us_per_item=" + usItem.toFixed(3) +
        " us_per_op=" + usOp.toFixed(3) +
        " ops=" + emittedOps +
        " items=" + items);
}

// Correctness antes que timing (U14): un bench que produce orden inválido
// falla en vez de medir velocidad de una implementación incorrecta.
function benchFail(name, detail) {
    console.log("BENCH-FAIL " + name + " " + detail);
}

// Aplica las ops emitidas a un shadow del orden del modelo: si el orden
// final del shadow difiere del modelo, el diff emitió índices inválidos
// (regresión U02) o reordenó mal — el tiempo medido no vale.
function verifyOrder(name, shadowKeys, modelItems, keyFn) {
    var ok = shadowKeys.length === modelItems.length;
    if (ok) {
        for (var i = 0; i < modelItems.length; i++) {
            if (shadowKeys[i] !== keyFn(modelItems[i])) { ok = false; break; }
        }
    }
    if (!ok) {
        benchFail(name,
            "orden-final shadow=" + shadowKeys.slice(0, 8).join(",") +
            "… esperado=" + modelItems.slice(0, 8).map(keyFn).join(",") + "…");
    }
    return ok;
}

function makeItems(prefix, n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push({ id: prefix + i, label: "Item " + prefix + i });
    return out;
}

function createListIR() {
    return {
        irVersion: 10,
        root: {
            id: "root", type: "column",
            children: [{
                id: "list", type: "column",
                list: {
                    items: { kind: "signal", signal: "items" },
                    keyFn: "itemKey",
                    renderItem: {
                        type: "row",
                        children: [{
                            type: "text",
                            text: { binding: { kind: "signal", signal: "label" }, initial: "" },
                        }],
                    },
                },
            }],
        },
        handlers: {},
    };
}
function itemKey(it) { return String(it.id); }

// 1. diff: reverse de N keys — el caso O(n) del treap (ADR-0039).
// El mount queda FUERA de la medición: se alterna fwd/rev sobre el
// mismo reconciler y se cronometra solo items.value (diff puro).
// Correctness (U14): el mount revela el contenedor lista (parentId con
// más insert-child) y siembra un shadow childId→posición; las ops del
// tramo medido lo mutan y el orden final se compara contra el modelo.
function benchDiffReverse(N, iter) {
    var items = signal(makeItems("k", N));
    var ops = [];
    createReconciler({
        ir: createListIR(), signals: { items: items },
        emit: function (op) { ops.push(op); }, keyFns: { itemKey: itemKey },
    });
    var fwd = makeItems("k", N);
    var rev = fwd.slice().reverse();
    var i, op;
    var perParent = {};
    for (i = 0; i < ops.length; i++) {
        op = ops[i];
        if (op.op === "insert-child")
            perParent[op.parentId] = (perParent[op.parentId] || 0) + 1;
    }
    var listParent = -1, best = 0;
    for (var p in perParent) {
        if (perParent[p] > best) { best = perParent[p]; listParent = +p; }
    }
    var shadow = [];
    for (i = 0; i < ops.length; i++) {
        op = ops[i];
        if (op.op === "insert-child" && op.parentId === listParent)
            shadow.splice(op.index, 0, op.childId);
    }
    var keyOf = {};
    for (i = 0; i < shadow.length; i++) keyOf[shadow[i]] = "k" + i;
    ops.length = 0;
    var emitted = 0;
    var t0 = now();
    for (var r = 0; r < iter; r++) {
        items.value = r % 2 ? fwd : rev;
        emitted += ops.length;
        for (i = 0; i < ops.length; i++) {
            op = ops[i];
            if (op.parentId !== listParent) continue;
            var pos = shadow.indexOf(op.childId);
            if (op.op === "move-child" || op.op === "insert-child") {
                if (pos >= 0) shadow.splice(pos, 1);
                shadow.splice(op.index, 0, op.childId);
            } else if (op.op === "remove-child") {
                if (pos >= 0) shadow.splice(pos, 1);
            }
        }
        ops.length = 0;
    }
    var name = "diff-reverse-n" + N;
    emit(name, iter, now() - t0, iter * N, emitted);
    // ops emitidas por update — evidencia de move-mínimo junto al tiempo
    console.log("BENCH-NOTE " + name + " ops_per_update=" + (emitted / iter).toFixed(0));
    var shadowKeys = shadow.map(function (cid) { return keyOf[cid] || "??"; });
    verifyOrder(name, shadowKeys, items.value, itemKey);
}

// 2. diff: mismo key, contenido nuevo (refresh por shallow-equal)
function benchDiffRefresh(N, iter) {
    var items = signal(makeItems("k", N));
    var ops = [];
    createReconciler({
        ir: createListIR(), signals: { items: items },
        emit: function (op) { ops.push(op); }, keyFns: { itemKey: itemKey },
    });
    var versions = [];
    for (var v = 0; v < 4; v++) {
        var next = [];
        for (var i = 0; i < N; i++) next.push({ id: "k" + i, label: "v" + v + "-" + i });
        versions.push(next);
    }
    ops.length = 0;
    var emitted = 0;
    var t0 = now();
    for (var r = 0; r < iter; r++) {
        items.value = versions[r % 4];
        emitted += ops.length;
        ops.length = 0;
    }
    emit("diff-refresh-n" + N, iter, now() - t0, iter * N, emitted);
}

// ── 3. encode: Display List binario con ops mixtas ───────────────────
function benchEncode(M, iter) {
    var ops = [];
    for (var i = 0; i < M; i++) {
        var k = i % 4;
        if (k === 0) ops.push({ op: "create-node", id: i, type: "text", style: { padding: 8, opacity: 0.9, color: "#fff" } });
        else if (k === 1) ops.push({ op: "update-style", id: i, style: { opacity: prng(), transform: { translateX: prng() * 100 }, color: "#abc" } });
        else if (k === 2) ops.push({ op: "update-text", id: i, value: "txt " + i });
        else ops.push({ op: "insert-child", parent: 0, id: i, index: i });
    }
    var t0 = now();
    var bytes = 0;
    for (var r = 0; r < iter; r++) {
        bytes += encodeDisplayList({ frame: r + 1, ops: ops }).byteLength;
    }
    emit("encode-ops-m" + M, iter, now() - t0, iter * M, iter * M);
    return bytes;
}

// ── 4. envelope: parse del contrato de eventos ────────────────────────
function benchEnvelope(iter) {
    var src = JSON.stringify(makeEnvelope("input", "user",
        { text: "café ☕", progress: 0.4, composing: true }, 12345));
    var t0 = now();
    var ok = 0;
    for (var r = 0; r < iter; r++) {
        var e = parseEnvelope(src);
        if (e && e.data.text.length > 0) ok++;
    }
    emit("envelope-parse", iter, now() - t0, iter, iter);
    return ok;
}

// ── 5. router: matchUrl sobre tabla compilada ────────────────────────
function benchRouter(iter) {
    var routes = defineRoutes([
        { path: "/" },
        { path: "/feed" },
        { path: "/items" },
        { path: "/items/:id" },
        { path: "/items/:id/details" },
        { path: "/users/:userId/posts/:postId" },
        { path: "/settings" },
        { path: "/search" },
        { path: "*" },
    ]);
    var compiled = compileRoutes(routes);
    var urls = ["/", "/feed", "/items", "/items/42", "/items/7/details",
        "/users/9/posts/33", "/settings", "/search", "/x/y/z"];
    var t0 = now();
    var hits = 0;
    for (var r = 0; r < iter; r++) {
        var m = matchUrl(urls[r % urls.length], compiled);
        if (m) hits++;
    }
    emit("router-match", iter, now() - t0, iter, iter);
    return hits;
}

// ── 6. native-list (ADR-0054): mismo array diff con cap native-list —
// el reconciler emite ops a nivel item; el host posee ventana/recycle.
// Comparar ops_per_update con diff-reverse: aquí no hay ops por fila.
function benchNativeList(N, iter) {
    var items = signal(makeItems("k", N));
    var ops = [];
    createReconciler({
        ir: createListIR(), signals: { items: items },
        emit: function (op) { ops.push(op); }, keyFns: { itemKey: itemKey },
        nativeList: true,
    });
    var fwd = makeItems("k", N);
    var rev = fwd.slice().reverse();
    // Shadow de keys: el mount siembra vía set-list-items; las ops
    // medidas (list-move/list-splice) lo mutan. list-update no toca orden.
    var shadow = [];
    for (var i = 0; i < ops.length; i++) {
        var op = ops[i];
        if (op.op === "set-list-items" && op.items) {
            for (var j = 0; j < op.items.length; j++)
                shadow.push(op.items[j].key);
        }
    }
    ops.length = 0;
    var emitted = 0;
    var t0 = now();
    for (var r = 0; r < iter; r++) {
        items.value = r % 2 ? fwd : rev;
        emitted += ops.length;
        for (i = 0; i < ops.length; i++) {
            op = ops[i];
            if (op.op === "list-move") {
                shadow.splice(op.to, 0, shadow.splice(op.from, 1)[0]);
            } else if (op.op === "list-splice") {
                var ins = [];
                if (op.items) {
                    for (var q = 0; q < op.items.length; q++)
                        ins.push(op.items[q].key);
                }
                shadow.splice.apply(shadow, [op.index, op.removeCount].concat(ins));
            }
        }
        ops.length = 0;
    }
    var name = "natlist-reverse-n" + N;
    emit(name, iter, now() - t0, iter * N, emitted);
    console.log("BENCH-NOTE " + name + " ops_per_update=" + (emitted / iter).toFixed(0));
    verifyOrder(name, shadow, items.value, itemKey);
}

// Warmup corto por workload (JIT/alloc steady-ish) + medición.
// U14: las corridas -warmup se conservan en raw pero nunca se agregan
// a la medición del mismo nombre (antes contaminaban diff-reverse-n200).
WARMUP = true;
benchDiffReverse(200, 3);
WARMUP = false;
benchDiffReverse(200, 10);
benchDiffReverse(1600, 5);
benchDiffRefresh(400, 10);
benchEncode(500, 20);
benchEnvelope(5000, 3);
benchRouter(5000, 3);
benchNativeList(1600, 5);

console.log("BENCH-END");
