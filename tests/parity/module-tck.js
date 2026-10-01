// Paridad del carril TCK-módulos (ADR-0095, spec §18) — corre
// runModuleTck contra el runtime web local + createTckModuleImpl,
// misma lista de checks que certifica al host nativo on-device.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

assert(TCK_MODULE === "elur.tck", "módulo de contrato elur.tck");
assert(tckModuleDef.name === "elur.tck" &&
    tckModuleDef.events.tick.class === "discrete" &&
    tckModuleDef.events.frame.class === "continuous" &&
    tckModuleDef.hostObjects.probe !== undefined &&
    tckModuleDef.permissions[0].id === "tck-perm",
    "def canónico completo");

registerWebModule(createTckModuleImpl());
var rt = createWebModuleRuntime();

runModuleTck(rt).then(function (rep) {
    assert(rep.ok === true, "report ok — host conforme");
    assert(rep.failed === 0, "sin checks fallidos");
    assert(rep.passed === rep.checks.length, "todos los checks pasaron");
    assert(rep.hello !== null && rep.hello.platform === "web",
        "hello web en el report");
    var named = {};
    for (var i = 0; i < rep.checks.length; i++) named[rep.checks[i].name] = rep.checks[i].ok;
    for (var k in named) {
        assert(named[k], "check '" + k + "'");
    }

    // Host roto: impl ausente → report failed (no excepción).
    unregisterWebModule(TCK_MODULE);
    var rt2 = createWebModuleRuntime();
    return runModuleTck(rt2);
}).then(function (rep2) {
    assert(rep2.ok === false, "host sin elur.tck → report failed");
    assert(rep2.checks[0].ok === false, "negotiate required marcado");

    console.log("PARITY-END module-tck passed=" + passed + " failed=" + failed);
    if (failed > 0) throw new Error("parity failed");
});
