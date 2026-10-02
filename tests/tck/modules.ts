// tests/tck/modules.ts — carril TCK-módulos on-device (ADR-0095 §18).
// Corre runModuleTck contra el ModuleRuntime real del host embebido:
//   bun run gen:tck-modules
//   adb push generated/elurTckModules.js /data/local/tmp/
//   am start -e appAsset elurTckModules.js -e engine quickjs|hermes
// Oracle: logcat — `[tck] <nombre> PASS|FAIL` + línea TCK-END.
// ElurTckModule lo registra MainActivity solo para assets elurTck* —
// el handshake lo publica y negotiate() lo resuelve como required.

import { createEmbeddedHost } from "../../src/backends/android";
import { runModuleTck } from "../../src/native/tck";
import { setModuleTraceLive } from "../../src/native/module";

// Traza live (ADR-0106): cada call/result del canal sale por logcat —
// diagnóstico del carril on-device.
setModuleTraceLive(true);
const host = createEmbeddedHost({});

runModuleTck(host.modules).then((rep) => {
    for (const c of rep.checks) {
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
    console.log(`[tck] TCK-END passed=${rep.passed} failed=${rep.failed}`);
});
