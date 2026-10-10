// cli/run-tck.mjs — corre el TCK de sesión (tests/tck/entry.ts →
// generated/elurTck.js) en los engines locales:
//   quickjs → qjs --std generated/elurTck.js
//   hermes  → hermesc elurTck.es5.js → .hbc → hermes
// El oracle es la línea TCK-END; el mismo bundle corre on-device via
// `-e appAsset elurTck.js` (ver tests/tck/entry.ts).
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const GEN = join(root, "generated");
const args = process.argv.slice(2);
const engineFlag = args.includes("--engine") ? args[args.indexOf("--engine") + 1] : "all";

const QJS = process.env.QJS_BIN
    ?? [join(root, "../quickjs-ng/build/qjs"), join(root, "./quickjs/build/qjs"),
    join(root, "../PoC/quickjs/build/qjs")].find(existsSync);
const HERMES = process.env.HERMES_BIN
    ?? [join(root, "../hermes/build/bin/hermes")].find(existsSync);
const HERMESC = process.env.HERMESC_BIN
    ?? [join(root, "../hermes/build/bin/hermesc"),
    join(root, "node_modules/hermes-compiler/hermesc/linux64-bin/hermesc")].find(existsSync);

// --bundle <name> elige el carril (default elurTck de sesión;
// elurTckModules = carril TCK-módulos ADR-0095 — en local sin
// ElurBridge el negotiate required falla: es la respuesta correcta,
// el carril certifica el host on-device).
const bundle = args.includes("--bundle")
    ? args[args.indexOf("--bundle") + 1]
    : "elurTck";

const src = join(GEN, `${bundle}.js`);
if (!existsSync(src)) {
    console.error(`[tck] generated/${bundle}.js no existe — correr \`bun run gen:tck\``);
    process.exit(1);
}
// El bundle puede importar signals globales (theme/colorScheme) — el
// host real evalúa elurSignals primero; el carril CLI lo concatena.
const signalsJs = join(GEN, "elurSignals.js");
const withSignals = (target) => {
    if (!existsSync(signalsJs)) return target;
    const tmp = join(tmpdir(), `elur-tck-pre-${bundle}-${target.endsWith(".es5.js") ? "es5" : "es"}.js`);
    const sig = target.endsWith(".es5.js")
        ? join(GEN, "elurSignals.es5.js")
        : signalsJs;
    writeFileSync(tmp,
        (existsSync(sig) ? readFileSync(sig, "utf8") : "") +
        "\n" + readFileSync(target, "utf8"));
    return tmp;
};

const lanes = [];
if (engineFlag === "all" || engineFlag === "qjs") {
    if (!QJS) {
        console.error("[tck] qjs no encontrado (QJS_BIN)");
        process.exit(1);
    }
    lanes.push({ name: "quickjs", run: () => spawnSync(QJS, ["--std", withSignals(src)], { encoding: "utf8" }) });
}
if (engineFlag === "all" || engineFlag === "hermes") {
    if (!HERMES || !HERMESC) {
        console.error("[tck] hermes/hermesc no encontrados (HERMES_BIN/HERMESC_BIN)");
        if (engineFlag === "hermes") process.exit(1);
    } else {
        const es5 = join(GEN, `${bundle}.es5.js`);
        if (!existsSync(es5)) {
            console.error(`[tck] falta ${bundle}.es5.js — correr \`bun run gen:tck\``);
            process.exit(1);
        }
        const tmp = join(tmpdir(), "elur-tck-hermes");
        mkdirSync(tmp, { recursive: true });
        lanes.push({
            name: "hermes",
            run: () => {
                const hbc = join(tmp, `${bundle}.hbc`);
                execFileSync(HERMESC, ["-emit-binary", "-O", "-out", hbc,
                    withSignals(es5)],
                    { encoding: "utf8" });
                return spawnSync(HERMES, [hbc], { encoding: "utf8" });
            },
            cleanup: () => rmSync(tmp, { recursive: true, force: true }),
        });
    }
}

let anyFail = false;
for (const lane of lanes) {
    const r = lane.run();
    lane.cleanup?.();
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    const end = out.match(/TCK-END passed=(\d+) failed=(\d+)/);
    const ok = r.status === 0 && end && end[2] === "0";
    console.log(`[tck:${lane.name}] ${ok ? "OK" : "FAIL"}` +
        (end ? ` passed=${end[1]} failed=${end[2]}` : " — sin TCK-END"));
    if (!ok) {
        anyFail = true;
        console.log(out.split("\n").filter((l) => l.includes("FAIL") || l.includes("[tck]")).join("\n"));
    }
}
process.exit(anyFail ? 1 : 0);
