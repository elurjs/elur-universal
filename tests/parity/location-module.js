// Paridad de @elurjs/location (ADR-0076 §8) bajo QuickJS-ng/Hermes —
// src/index.ts es DOM-free: def + locate() sobre el wire de comandos.
// La impl sintética replica las tres salidas del binding: fix,
// permission_denied y unavailable.

var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var geoMode = "fix"; // fix | denied | unavailable
var locImpl = {
    name: "location",
    attach: function () { },
    onEventSubscription: function () { },
    onSessionEnd: function () { },
    onCancel: function () { },
    onCommand: function (_id, command, _argsJson, reply) {
        if (command !== "locate") {
            reply.err("unknown_command", command);
            return;
        }
        if (geoMode === "denied") {
            reply.err("permission_denied", "denegado");
        } else if (geoMode === "unavailable") {
            reply.err("unavailable", "sin fix");
        } else {
            reply.ok(JSON.stringify({ lat: 4.61, lng: -74.08, accuracy: 25 }));
        }
    },
};

unregisterWebModule("location");
registerWebModule(locImpl);

assert(locationModuleDef.permissions.length === 1 &&
    locationModuleDef.permissions[0].android === "android.permission.ACCESS_COARSE_LOCATION",
    "def declara el permiso dangerous android");
assert(locationModuleDef.permissions[0].required === true,
    "permiso marcado required");

var rt = createWebModuleRuntime();
rt.negotiate({ required: [locationModuleDef] }).then(function (neg) {
    assert(neg.ok === true, "negotiate location ok");
    var entry = neg.handles["location"];
    return locate(entry).then(function (r) {
        assert(typeof r === "object" && r !== null &&
            Math.abs(r.lat - 4.61) < 0.001 && r.accuracy === 25,
            "locate → fix {lat,lng,accuracy}");
        geoMode = "denied";
        return locate(entry);
    }).then(function (r) {
        assert(r === "denied", "permission_denied wire → 'denied'");
        geoMode = "unavailable";
        return locate(entry);
    }).then(function (r) {
        assert(r === "unavailable", "unavailable wire → 'unavailable'");
        return locate(null);
    }).then(function (r) {
        assert(r === null, "entry null → null");
        console.log("PARITY-END location-module passed=" + passed + " failed=" + failed);
        if (failed > 0) throw new Error("parity failed");
    });
});
