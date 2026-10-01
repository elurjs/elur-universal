// Paridad de elur.plugin.json (ADR-0077) bajo QuickJS-ng/Hermes —
// pluginManifest.ts es DOM-free: generación desde el def, verificación
// anti-deriva y chequeo de forma deben dar el mismo resultado en todos
// los motores (el tooling que consuma el manifest confía en el def).
var passed = 0;
var failed = 0;
function assert(cond, msg) {
    if (cond) { passed++; } else { failed++; console.log("FAIL: " + msg); }
}

var cameraDef = {
    name: "elur.camera",
    abiVersion: NATIVE_ABI_VERSION,
    version: "0.1.0",
    capabilities: ["elur.camera", "elur.shared-memory"],
    platforms: ["android", "web"],
    permissions: [
        { id: "camera", required: true, android: "android.permission.CAMERA" },
    ],
    commands: {
        takePhoto: { input: { quality: "number?" }, output: { uri: "string" } },
    },
    hostObjects: {
        session: {
            props: { lens: "string" },
            methods: { focus: { input: { x: "number" }, output: {} } },
            events: { focused: { class: "discrete" } },
        },
    },
    platformViews: { preview: { props: { torch: "boolean" } } },
    sharedMemory: { frame: { byteLength: "number", mode: "'plain'" } },
};

// generación — exports espejan el def, ordenados
var m = defToPluginManifest(cameraDef, { name: "@elurjs/camera" });
assert(m.name === "@elurjs/camera", "name = paquete");
assert(m.moduleName === "elur.camera", "moduleName = def.name");
assert(m.abiVersion === NATIVE_ABI_VERSION, "abiVersion del def");
assert(m.version === "0.1.0", "version del def");
assert(m.platforms.join(",") === "android,web", "platforms del def");
assert(m.capabilities.join(",") === "elur.camera,elur.shared-memory",
    "capabilities ordenadas");
assert(m.permissions.length === 1, "permissions → decl único");
assert(m.permissions[0].id === "camera" &&
    m.permissions[0].required === true &&
    m.permissions[0].android === "android.permission.CAMERA",
    "permissions → decl completo (ADR-0102)");
assert(m.exports.commands.join(",") === "takePhoto", "exports.commands");
assert(m.exports.hostObjects.join(",") === "session", "exports.hostObjects");
assert(m.exports.platformViews.join(",") === "preview",
    "exports.platformViews");
assert(m.exports.sharedMemory.join(",") === "frame", "exports.sharedMemory");

// def inválido → no se emite
var threw = 0;
try {
    defToPluginManifest({ name: "x", abiVersion: 99, capabilities: ["c"] },
        { name: "x" });
} catch (e) { threw++; }
assert(threw === 1, "def inválido → throw, sin manifest");

// anti-deriva — generado fresco → cero; mutado → listado
var drift = verifyPluginManifest(m, cameraDef);
assert(drift.length === 0, "manifest fresco en sync");

var stale = JSON.parse(JSON.stringify(m));
stale.abiVersion = 2;
stale.exports.commands = ["takePhoto", "recordVideo"];
stale.capabilities = ["elur.camera"];
drift = verifyPluginManifest(stale, cameraDef);
assert(drift.length === 3, "3 derivas reportadas, tiene " + drift.length);
assert(drift.join("|").indexOf("abiVersion") >= 0, "deriva abiVersion");
assert(drift.join("|").indexOf("exports.commands") >= 0,
    "deriva exports.commands");
assert(drift.join("|").indexOf("capabilities") >= 0, "deriva capabilities");

// well-formedness — plataforma fuera de vocabulario y exports incompletos
var badShape = JSON.parse(JSON.stringify(m));
badShape.platforms = ["android", "toaster"];
delete badShape.exports.hostObjects;
var errs = checkPluginManifestShape(badShape);
assert(errs.length === 2, "shape: platform + exports.hostObjects, tiene " +
    errs.length);
assert(errs[0].indexOf("toaster") >= 0, "platform fuera de vocabulario");
assert(errs[1].indexOf("hostObjects") >= 0, "exports.hostObjects requerido");
assert(checkPluginManifestShape(m).length === 0, "shape válido sin errores");

// capabilities duplicadas entre paquetes
var dup = checkDuplicateCapabilities([
    { name: "@a/cam", capabilities: ["elur.camera", "x.a"] },
    { name: "@b/cam", capabilities: ["elur.camera", "x.b"] },
]);
assert(dup["elur.camera"].join(",") === "@a/cam,@b/cam", "duplicada detectada");
assert(dup["x.a"] === undefined && dup["x.b"] === undefined,
    "únicas no reportadas");
assert(Object.keys(checkDuplicateCapabilities([{ name: "n", capabilities: [] }])).length === 0,
    "sin duplicadas → {}");

// fallback web viaja desde el def (ADR-0082 — fuente de verdad)
var camDefWeb = {
    name: "elur.camera", abiVersion: NATIVE_ABI_VERSION, version: "1.0.0",
    capabilities: ["elur.camera"], platforms: ["android", "web"],
    commands: { take: { input: {}, output: {} } },
    fallback: { web: "./camera.web.js" },
};
var mw = defToPluginManifest(camDefWeb, { name: "@elurjs/camera" });
assert(mw.fallback.web === "./camera.web.js", "fallback.web en manifest");
mw.fallback = { web: "./otro.js" };
assert(verifyPluginManifest(mw, camDefWeb).length > 0,
    "deriva de fallback.web detectada");

// determinismo — generar dos veces da el mismo JSON
assert(JSON.stringify(defToPluginManifest(cameraDef, { name: "@elurjs/camera" })) ===
    JSON.stringify(m), "generación determinista");

console.log("PARITY-END plugin-manifest passed=" + passed + " failed=" + failed);
if (failed > 0) throw new Error("parity failed");
