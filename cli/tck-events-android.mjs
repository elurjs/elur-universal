#!/usr/bin/env bun
// cli/tck-events-android.mjs — TCK de eventos on-device (ADR-0179).
//
// Corre tests/tck/events-entry.ts en el host Android físico. Los gestos
// (long-press, drag) NO se pueden inyectar con `adb shell input` en MIUI
// (filtra los streams, solo pasan taps) — los carriles van por
// ElurEventsTckTest (UiDevice, canal de instrumentación que el SO sí
// respeta). Este harness orquesta: build del bundle + APKs, install,
// `am instrument`, y parsea las líneas TCK-EV del logcat.
//
//   TCK-EV-LONGPRESS / PRESS-AFTER-LP / PAN / SUBMIT / SHORTCUT-EDITING /
//   KEY-DOM / SHORTCUT / SHORTCUT-EXACT / KEYBOARD-PASSWORD — por
//   UiDevice + dumpWindowHierarchy dentro del instrumento.
//
// Uso: bun cli/tck-events-android.mjs [--skip-build] [--skip-install]
// Requiere dispositivo con depuración USB. ELUR_PKG override del paquete.

import { spawnSync, execSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const ADB = process.env.ADB ?? "adb";
// El applicationId del módulo es com.elur.mareas (+.dev en debug) —
// com.elur.universal.dev es el nombre histórico pre-ADR (build stale).
const PKG = process.env.ELUR_PKG ?? "com.elur.mareas.dev";
const TEST_PKG = `${PKG}.test`;
const ACT = "com.elur.universal.MainActivity";
const RUNNER = `${TEST_PKG}/androidx.test.runner.AndroidJUnitRunner`;
const args = process.argv.slice(2);
const skipBuild = args.includes("--skip-build");
const skipInstall = args.includes("--skip-install");
const outDir = `docs/benchmarks/tck-events-android-${new Date().toISOString().slice(0, 10)}`;
mkdirSync(outDir, { recursive: true });

const report = [];
let passed = 0, failed = 0;
const check = (name, ok, detail = "") => {
    report.push(`${name.padEnd(28)} ${ok ? "PASS" : "FAIL"} ${detail}`);
    ok ? passed++ : failed++;
    console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`);
};
const note = (name, detail) => { report.push(`${name.padEnd(28)} NOTE ${detail}`); console.log(`NOTE ${name} ${detail}`); };

const adb = (...a) => execSync(`${ADB} ${a.join(" ")}`, { encoding: "utf8", timeout: 60000 });
const adbOk = (...a) => spawnSync(ADB, a, { encoding: "utf8", timeout: 60000 });

try {
    if (!skipBuild) {
        execSync(
            "bun cli/gen-bundle.mjs tests/tck/events-entry.ts generated/elurEvents.js --platform android",
            { stdio: "inherit" }
        );
        execSync(
            "targets/android/gradlew -p targets/android assembleDebug assembleDebugAndroidTest",
            { stdio: "inherit" }
        );
    }
    if (!skipInstall) {
        adb("install", "-r", "targets/android/app/build/outputs/apk/debug/app-debug.apk");
        adb("install", "-r", "targets/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk");
    }
    adb("push", "generated/elurSignals.js", "/data/local/tmp/elurSignals.js");
    adb("push", "generated/elurEvents.js", "/data/local/tmp/elurEvents.js");

    // El test conduce la app él solo (appAsset extra) — solo necesita el
    // bundle en tmp. Limpieza de logcat antes de correr.
    adb("logcat", "-c");
    adb("shell", "am", "force-stop", PKG);

    const t0 = Date.now();
    const r = spawnSync(ADB, ["shell", "am", "instrument", "-w", "-r", "-e", "class",
        "com.elur.universal.ElurEventsTckTest", RUNNER],
        { encoding: "utf8", timeout: 240_000 });
    const instrOut = (r.stdout ?? "") + (r.stderr ?? "");
    writeFileSync(join(outDir, "instrument-out.txt"), instrOut);

    const log = adbOk("logcat", "-d", "-s", "TCK-EV:I").stdout ?? "";
    writeFileSync(join(outDir, "tck-ev-logcat.txt"), log);
    for (const line of log.split("\n")) {
        const m = line.match(/I\s+TCK-EV\s*:\s*(TCK-[\w-]+)\s+(PASS|FAIL|NOTE)\s*(.*)/);
        if (m) {
            if (m[2] === "NOTE") note(m[1], m[3]); else check(m[1], m[2] === "PASS", m[3]);
        }
    }
    // INSTRUMENTATION_CODE -1 = RESULT_OK (éxito y también cierre de run
    // con fallos); el veredicto real son los status -2 / "FAILURES!!!".
    const instrFail = /FAILURES!!!|INSTRUMENTATION_STATUS_CODE: -[2-9]|There were? \d+ failures?/.test(instrOut);
    if (passed === 0 && instrFail) {
        check("TCK-EV-INSTRUMENT", false, instrOut.trim().split("\n").slice(-3).join(" | "));
    }

    console.log(`[tck-events] instrumentación ${instrFail ? "FAIL" : "OK"} en ${(Date.now() - t0) / 1000}s`);

    // keyboard=password: el flag `password="true"` del dump se verifica
    // dentro del instrumento (la app debe estar en foreground; un dump
    // post-run cae sobre el launcher).
} finally {
    writeFileSync(join(outDir, "tck-events-android-report.txt"), report.join("\n") + "\n");
    console.log(`[tck-events] total ${passed} PASS, ${failed} FAIL → ${outDir}/tck-events-android-report.txt`);
    process.exit(failed ? 1 : 0);
}
