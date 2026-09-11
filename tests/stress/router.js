// scripts/stress-router.js
// Pruebas de estrés del Router Universal — ejecutables en V8, QuickJS-ng y Hermes.
// Valida navegación masiva, deep links, anti-race, memoria, redirects, rutas anidadas.

var signal = globalThis.signal;
var effect = globalThis.effect;
var batch = globalThis.batch || function (fn) { return fn(); };

var results = { passed: 0, failed: 0, log: [] };

function assert(cond, msg) {
    if (cond) { results.passed++; }
    else { results.failed++; results.log.push("FAIL: " + msg); }
}

function assertEq(actual, expected, msg) {
    if (actual === expected) { results.passed++; }
    else { results.failed++; results.log.push("FAIL: " + msg + " — expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual)); }
}

// ── Polyfill setImmediate para Hermes ──
if (typeof globalThis.setImmediate === 'undefined') {
    var __imQueue = [];
    var __draining = false;
    globalThis.setImmediate = function (fn) {
        __imQueue.push(fn);
        if (!__draining) {
            __draining = true;
            while (__imQueue.length > 0) { try { __imQueue.shift()(); } catch (e) { } }
            __draining = false;
        }
        return 0;
    };
    globalThis.clearImmediate = function (id) { };
}

// ── Rutas ──
var routes = defineRoutes([
    { path: "/" },
    { path: "/items" },
    { path: "/items/:id", parent: "/items" },
    { path: "/items/:id/details", parent: "/items/:id" },
    { path: "/settings" },
    { path: "/login" },
    { path: "*", redirect: "/" }
]);

var nullAdapter = { start: function () { }, onCommit: function () { }, revert: function () { }, dispose: function () { } };
var router = createRouter({ routes: routes, shells: defineShells([]) });
router.connect(nullAdapter);

function now() { return typeof Date.now === 'function' ? Date.now() : 0; }

// ═══════════════════════════════════════════════════════════════════
// STRESS 1: Navegación masiva — 1000 push + pop hasta vaciar
// ═══════════════════════════════════════════════════════════════════
async function stress1_massivePushPop() {
    var N = 1000;
    var t0 = now();

    // Push N veces a rutas diferentes
    for (var i = 0; i < N; i++) {
        await router.push("/items/" + (i % 100 + 1));
    }
    var stackMax = router.stack.value.length;
    assert(stackMax < N, "stack no crece a " + N + " (got " + stackMax + ")");

    // Pop hasta que canPop = false
    var popCount = 0;
    while (router.canPop.value) {
        await router.pop();
        popCount++;
        if (popCount > N + 10) break; // safety
    }
    // El stack sintetico de /items/:id es [/, /items, /items/:id]
    // Tras los push, el stack se reconstruye a 2 entries max
    // Pop nos lleva al parent (/items o /)
    assert(router.current.value.path === "/" || router.current.value.path === "/items",
           "tras pop masivo, ruta = / o /items (got " + router.current.value.path + ")");
    assertEq(router.canPop.value, false, "tras pop masivo, canPop = false");

    console.log("[stress1] " + N + " push + " + popCount + " pop en " + (now() - t0) + "ms, stackMax=" + stackMax);
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 2: Deep links masivos — 500 replace con stack sintético
// ═══════════════════════════════════════════════════════════════════
async function stress2_deepLinks() {
    var N = 500;
    var t0 = now();

    for (var i = 0; i < N; i++) {
        await router.replace("/items/" + (i + 1));
        assertEq(router.current.value.path, "/items/:id", "deep link #" + i + " match");
        assertEq(router.current.value.params.id, String(i + 1), "deep link #" + i + " params.id");
    }
    console.log("[stress2] " + N + " deep links en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 3: Anti-race por generación
// ═══════════════════════════════════════════════════════════════════
async function stress3_antiRace() {
    var t0 = now();

    // Disparar A, luego B sin esperar A
    router.push("/items/1");
    await router.push("/settings");
    assertEq(router.current.value.path, "/settings", "anti-race: última gana");

    // 4 navegaciones rápidas
    await router.push("/");
    await router.push("/items/2");
    await router.push("/settings");
    await router.push("/items/99");
    assertEq(router.current.value.path, "/items/:id", "anti-race: 4 nav, última gana");
    assertEq(router.current.value.params.id, "99", "anti-race: params correctos");

    console.log("[stress3] anti-race validado en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 4: Memoria — push/pop alternado 500 veces
// ═══════════════════════════════════════════════════════════════════
async function stress4_memoryLeak() {
    var N = 500;
    var t0 = now();

    await router.replace("/");
    var initialStack = router.stack.value.length;

    for (var i = 0; i < N; i++) {
        await router.push("/items/" + (i + 1));
        await router.pop();
    }
    var finalStack = router.stack.value.length;
    // push a /items/:id construye stack sintetico [/, /items, /items/:id]
    // pop vuelve a [/, /items] — pero replace("/") resetea a [/]
    // El stack final puede ser 1 o 2 dependiendo de si el pop va a /items o /
    assert(finalStack <= initialStack + 1, "push/pop 500x: stack no crece (init=" + initialStack + ", final=" + finalStack + ")");
    assert(router.current.value.path === "/" || router.current.value.path === "/items",
           "push/pop 500x: ruta = / o /items (got " + router.current.value.path + ")");

    console.log("[stress4] " + N + " push/pop alternados en " + (now() - t0) + "ms, stack=" + finalStack + " (init=" + initialStack + ")");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 5: Redirects en cadena — 100 rutas inexistentes
// ═══════════════════════════════════════════════════════════════════
async function stress5_redirects() {
    var N = 100;
    var t0 = now();

    for (var i = 0; i < N; i++) {
        await router.push("/nonexistent/route/" + i);
        assertEq(router.current.value.path, "/", "redirect #" + i + " → /");
    }
    console.log("[stress5] " + N + " redirects en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 6: Rutas anidadas — /items/:id/details con parent
// ═══════════════════════════════════════════════════════════════════
async function stress6_nestedRoutes() {
    var t0 = now();

    await router.replace("/");
    await router.push("/items/5");
    await router.push("/items/5/details");

    assertEq(router.current.value.path, "/items/:id/details", "ruta anidada match");
    assertEq(router.current.value.params.id, "5", "ruta anidada params.id");

    await router.back();
    assertEq(router.current.value.path, "/items/:id", "back desde details → /items/:id");

    await router.back();
    assertEq(router.current.value.path, "/items", "back desde /items/:id → /items");

    console.log("[stress6] rutas anidadas en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 7: resolve() masivo — 1000 resolves sin navegar
// ═══════════════════════════════════════════════════════════════════
function stress7_resolveMassive() {
    var N = 1000;
    var t0 = now();
    var currentBefore = router.current.value.path;

    for (var i = 0; i < N; i++) {
        var match = router.resolve("/items/" + (i + 1));
        assertEq(match.path, "/items/:id", "resolve #" + i + " path");
        assertEq(match.params.id, String(i + 1), "resolve #" + i + " params.id");
    }
    assertEq(router.current.value.path, currentBefore, "resolve no cambia current");

    console.log("[stress7] " + N + " resolve() en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 8: isActive() masivo
// ═══════════════════════════════════════════════════════════════════
function stress8_isActiveMassive() {
    var N = 1000;
    var t0 = now();

    for (var i = 0; i < N; i++) {
        router.isActive("/items");
        router.isActive("/");
        router.isActive("/settings");
    }

    assert(router.isActive("/"), "isActive / true");
    assert(!router.isActive("/settings"), "isActive /settings false");

    console.log("[stress8] " + (N * 3) + " isActive() en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// STRESS 9: Navegación con patrones variados — 200 ciclos
// ═══════════════════════════════════════════════════════════════════
async function stress9_variedPatterns() {
    var N = 200;
    var t0 = now();
    var paths = ["/", "/items", "/items/1", "/items/2", "/items/3", "/settings", "/login"];

    for (var i = 0; i < N; i++) {
        var path = paths[i % paths.length];
        await router.push(path);
        var match = router.current.value;
        // Verificar que la ruta actual es válida
        assert(match !== null, "patrón variado #" + i + " current no null");
        // Redirect de /login → / (no tiene shell, pero no debe crashear)
    }
    console.log("[stress9] " + N + " push con patrones variados en " + (now() - t0) + "ms");
}

// ═══════════════════════════════════════════════════════════════════
// Ejecutar todo secuencialmente
// ═══════════════════════════════════════════════════════════════════
async function runAll() {
    console.log("=== Elur Router Universal — Stress Tests ===");
    console.log("");

    await stress1_massivePushPop();
    await stress2_deepLinks();
    await stress3_antiRace();
    await stress4_memoryLeak();
    await stress5_redirects();
    await stress6_nestedRoutes();
    stress7_resolveMassive();
    stress8_isActiveMassive();
    await stress9_variedPatterns();

    console.log("");
    console.log("=== Stress Test Results ===");
    console.log("Passed: " + results.passed);
    console.log("Failed: " + results.failed);
    if (results.log.length > 0) {
        console.log(results.log.join("\n"));
    }
    globalThis.__stressTestResults = results;
    return results;
}

// Ejecutar
runAll();
