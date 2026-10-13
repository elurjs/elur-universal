// tests/tck/modules.ts — carril TCK-módulos on-device (ADR-0095 §18).
// Corre runModuleTck contra el ModuleRuntime real del host embebido:
//   bun run gen:tck-modules
//   adb push generated/elurTckModules.js /data/local/tmp/
//   am start -e appAsset elurTckModules.js -e engine quickjs|hermes
//   (Linux: elur-linux --dir generated --app elurTckModules.js)
// Oracle: stdout/logcat — `[tck] <nombre> PASS|FAIL` + línea TCK-END.
// El host registra el módulo de contrato `elur.tck` solo para assets
// `elurTck*` (ElurTckModule.kt en Android, elur_tck_module.cpp en
// Linux) — el handshake lo publica y negotiate() lo resuelve required.

import { createEmbeddedHost } from "../../src/backends/native";
import { runModuleTck } from "../../src/native/tck";
import { setModuleTraceLive } from "../../src/native/module";

// Traza live (ADR-0106): cada call/result del canal sale por el log —
// diagnóstico del carril on-device.
setModuleTraceLive(true);
const host = createEmbeddedHost({});

runModuleTck(host.modules).then((rep) => {
    // Además del checklist del runtime: ningún payload de canal
    // reservado llegó como JSON inválido durante el carril (un host que
    // corrompe una reply la pierde en silencio sin este conteo).
    const protoErrors = host.metrics().hostProtocolErrors;
    const checks = rep.checks.concat([{
        name: "host: cero payloads JSON inválidos en canales reservados",
        ok: protoErrors === 0,
        detail: protoErrors ? String(protoErrors) : undefined,
    }]);
    let failed = 0;
    for (const c of checks) {
        if (!c.ok) failed++;
        console.log(
            `[tck] ${c.name} ${c.ok ? "PASS" : "FAIL"}` +
            (c.detail ? " — " + c.detail : ""),
        );
    }
    const hello = rep.hello;
    console.log(
        "[tck] hello " +
        (hello
            ? `platform=${hello.platform} sessionId=${hello.sessionId} ` +
            `modules=[${hello.modules.join(",")}]`
            : "null"),
    );
    console.log(
        `[tck] TCK-END passed=${checks.length - failed} failed=${failed}`);
});
