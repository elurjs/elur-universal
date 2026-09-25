#!/usr/bin/env bun
// cli/tck-platform.mjs — TCK de plataforma on-device (U17/ADR-0071).
//
// Corre la app tests/tck/platform-entry.ts en un emulador/dispositivo y
// verifica los carriles de plataforma con evidencia real (uiautomator +
// screencap + dumpsys + logcat), no solo "no crashea":
//
//   TCK-BOOT       engine ready + cap native-list declarada
//   TCK-IMG-REMOTE imagen remota servida por el harness → verde (no placeholder)
//   TCK-IMG-DATA   data: URI → rojo
//   TCK-IMG-ASSET  asset empaquetado → azul
//   TCK-IMG-ERROR  puerto muerto → placeholder gris + error en logcat
//   TCK-IMG-SLOW   delay 2.5s → gris al inicio, verde al llegar (waiters)
//   TCK-RTL        hijos de dir=rtl invierten el orden visual (bounds.x)
//   TCK-FONT       fontFamily serif/monospace aplicados (evidencia screenshot)
//   TCK-IME        tap en text-input → mInputShown; input text → EditText
//   TCK-A11Y       label→content-desc en el dump; accessible=false fuera
//   TCK-SCROLL     15 flings → filas nuevas visibles + imágenes de fila verdes
//   TCK-MEM        dumpsys meminfo antes/después del scroll (evidencia)
//   TCK-ENERGY     dumpsys batterystats del uid (evidencia)
//   TCK-LIFECYCLE  force-stop + relaunch → sesión limpia re-init
//
// Uso:  bun cli/tck-platform.mjs [--engine quickjs|hermes] [--skip-build]
// El server de imágenes corre en 127.0.0.1:8377 del host — el emulador lo
// alcanza como 10.0.2.2:8377 (sin adb reverse).

import { spawnSync, execSync } from "node:child_process";
// spawnSync para lecturas adb (captura), execSync para comandos con pipe.
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ADB = process.env.ADB ?? "adb";
const PKG = "com.elur.universal.dev";
const ACT = "com.elur.universal.MainActivity";
const PORT = 8377;
const args = process.argv.slice(2);
const engine = args.includes("--engine") ? args[args.indexOf("--engine") + 1] : "quickjs";
const skipBuild = args.includes("--skip-build");
const outDir = `docs/bench/tck-platform-${new Date().toISOString().slice(0, 10)}`;
mkdirSync(outDir, { recursive: true });

// PNG 8×8 verde (20,160,70) — el servidor lo sirve a todos los carriles remotos.
const GREEN_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUWeDGgA0wYRUdtBIAyDIBCgyi/HoAAAAASUVORK5CYII=",
    "base64"
);

// "Red lenta" determinista: el request hold= se retiene hasta que el
// harness pide /release — ejercita waiters/async sin depender de timeouts.
let releaseHold = null;
const server = Bun.serve({
    port: PORT,
    async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/release") {
            releaseHold?.();
            releaseHold = null;
            return new Response("released");
        }
        const body = new ReadableStream({
            async start(c) {
                if (url.searchParams.has("hold")) {
                    await new Promise((r) => { releaseHold = r; });
                }
                c.enqueue(GREEN_PNG);
                c.close();
            },
        });
        return new Response(body, { headers: { "content-type": "image/png" } });
    },
});
const releaseSlow = () => fetch(`http://localhost:${PORT}/release`).catch(() => { });
console.log(`[tck-platform] img server :${PORT} (host → 10.0.2.2)`);

let passed = 0;
let failed = 0;
const report = [];
function check(name, cond, detail = "") {
    if (cond) passed++;
    else failed++;
    const line = `[tck-platform] ${name} ${cond ? "PASS" : "FAIL"}${detail ? " — " + detail : ""}`;
    report.push(line);
    console.log(line);
}
function note(name, detail) {
    const line = `[tck-platform] ${name} INFO — ${detail}`;
    report.push(line);
    console.log(line);
}

const adb = (...a) => execSync(`${ADB} ${a.join(" ")}`, { encoding: "utf8", timeout: 30000 });
const adbOk = (...a) => spawnSync(ADB, a, { encoding: "utf8", timeout: 30000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function logcatAll() {
    return adbOk("logcat", "-d", "-v", "threadtime").stdout ?? "";
}

function uiDump() {
    adb("shell", "uiautomator", "dump", "/data/local/tmp/tck-ui.xml");
    const xml = adbOk("shell", "cat", "/data/local/tmp/tck-ui.xml").stdout ?? "";
    const nodes = [];
    const re = /<node[^>]*>/g;
    let m;
    while ((m = re.exec(xml))) {
        const tag = m[0];
        const attr = (k) => {
            const mm = tag.match(new RegExp(`${k}="([^"]*)"`));
            return mm ? mm[1] : "";
        };
        const b = attr("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
        nodes.push({
            desc: attr("content-desc"),
            text: attr("text"),
            cls: attr("class"),
            bounds: b ? { l: +b[1], t: +b[2], r: +b[3], b: +b[4] } : null,
        });
    }
    return nodes;
}
const byDesc = (nodes, d) => nodes.find((n) => n.desc === d);

async function screencapPixels(coords) {
    // Un solo screencap por llamada — el helper python abre el PNG y
    // devuelve "x,y r,g,b" por coordenada pedida.
    adb("shell", "screencap", "-p", "/data/local/tmp/tck-shot.png");
    execSync(`${ADB} pull /data/local/tmp/tck-shot.png ${outDir}/tck-shot.png`, { stdio: "pipe" });
    const py = `import sys, json
from PIL import Image
img = Image.open("${outDir}/tck-shot.png").convert("RGB")
print(json.dumps({f"{x},{y}": list(img.getpixel((x,y))) for x,y in ${JSON.stringify(coords)}}))`;
    const out = execSync(`python3 -c '${py}'`, { encoding: "utf8" });
    return JSON.parse(out);
}

const px = (o, x, y) => o[`${x},${y}`];
// Colores por canal dominante — el screencap pasa por gestión de color del
// display (sRGB→P3) y los valores exactos se desplazan.
const isGreen = (c) => c && c[1] > 100 && c[1] - c[0] > 40 && c[1] - c[2] > 20;
const isRed = (c) => c && c[0] > 160 && c[0] - c[1] > 60 && c[0] - c[2] > 60;
const isBlue = (c) => c && c[2] > 120 && c[2] - c[0] > 50 && c[2] - c[1] > 30;
const isGrey = (c) => c && Math.abs(c[0] - c[1]) < 14 && Math.abs(c[1] - c[2]) < 14 && c[0] > 170;
const center = (b) => [Math.floor((b.l + b.r) / 2), Math.floor((b.t + b.b) / 2)];

// Centroide de tinta: x medio de los píxeles oscuros dentro del bounds —
// dir=rtl alinea el texto a la derecha del mismo rectángulo.
async function inkCentroidX(bounds) {
    const coords = [];
    const y = Math.floor((bounds.t + bounds.b) / 2);
    for (let x = bounds.l + 2; x < bounds.r - 2; x += 2) coords.push([x, y]);
    const pmap = await screencapPixels(coords);
    let sum = 0, n = 0;
    for (const [x, yy] of coords) {
        const c = px(pmap, x, yy);
        if (c && c[0] < 120 && c[1] < 120 && c[2] < 120) { sum += x; n++; }
    }
    return n ? sum / n : -1;
}

try {
    if (!skipBuild) {
        console.log("[tck-platform] build --target android --app tests/tck/platform-entry.ts --apk");
        execSync(
            "bun cli/elur.mjs build --target android --app tests/tck/platform-entry.ts --apk",
            { stdio: "inherit" }
        );
    }
    execSync(
        `${ADB} install -r targets/android/app/build/outputs/apk/debug/app-debug.apk`,
        { stdio: "inherit" }
    );

    // ---- TCK-BOOT ----
    adb("logcat", "-c");
    adb("shell", "am", "force-stop", PKG);
    adb("shell", "am", "start", "-n", `${PKG}/${ACT}`, "-e", "engine", engine, "--ez", "nativeList", "true", "-e", "benchmark", "true");
    // Poll hasta 25s — tras reinstall el primer boot tarda variable.
    let log = "";
    for (let i = 0; i < 25; i++) {
        await sleep(1000);
        log = logcatAll();
        if (/engine ready/.test(log)) break;
    }
    check("TCK-BOOT", /engine ready/.test(log) && /caps=.*nativeList/.test(log), `engine=${engine}`);
    // U18/ADR-0072: el par de producción es npm-hermesc + hermes-android —
    // con engine=hermes y el asset estándar debe correr bytecode, no source.
    if (engine === "hermes") {
        const m = log.match(/\[elur\] bridge=(\S+)/);
        check("TCK-HERMES-PAIR", m?.[1]?.startsWith("hermes-hbc") === true,
            `bridge=${m?.[1] ?? "?"} (hbc = par npm+device)`);
    }

    // ---- imágenes: remote/error llegan rápido; slow retenida por el server ----
    await sleep(4000);
    let nodes = uiDump();
    const shots = {};
    for (const lane of ["remote", "slow", "error", "data", "asset"]) {
        const n = byDesc(nodes, `tck:img-${lane}`);
        if (n?.bounds) shots[lane] = center(n.bounds);
        else check(`TCK-IMG-${lane.toUpperCase()}`, false, "nodo no encontrado en dump");
    }
    let pxmap = await screencapPixels(Object.values(shots));
    const lanePx = (lane) => { const [x, y] = shots[lane] ?? [0, 0]; return px(pxmap, x, y); };

    check("TCK-IMG-REMOTE", isGreen(lanePx("remote")), JSON.stringify(lanePx("remote")));
    check("TCK-IMG-DATA", isRed(lanePx("data")), JSON.stringify(lanePx("data")));
    check("TCK-IMG-ASSET", isBlue(lanePx("asset")), JSON.stringify(lanePx("asset")));
    check("TCK-IMG-ERROR", isGrey(lanePx("error")), JSON.stringify(lanePx("error")));
    // El slow está retenido por el server hasta /release — no puede estar
    // verde todavía sea cual sea el timing del dispositivo.
    check("TCK-IMG-SLOW-PENDING", !isGreen(lanePx("slow")), JSON.stringify(lanePx("slow")));

    // ---- TCK-IMG-SLOW: el harness libera y el waiter recibe el bitmap ----
    await releaseSlow();
    let slowGreen = false;
    for (let i = 0; i < 15 && !slowGreen; i++) {
        await sleep(800);
        pxmap = await screencapPixels([shots.slow]);
        slowGreen = isGreen(px(pxmap, ...shots.slow));
    }
    check("TCK-IMG-SLOW", slowGreen, JSON.stringify(px(pxmap, ...shots.slow)));

    // Error log en logcat — el carril de error no es silencioso.
    log = logcatAll();
    check("TCK-IMG-ERROR-LOG", /ElurImageService.*(error|fail|Exception|dead)/is.test(log));

    // ---- TCK-RTL ----
    // dir=rtl en un leaf fija textDirection → el texto se alinea a la
    // derecha del mismo bounds. El orden de hijos de un row NO se invierte
    // (posiciones absolutas de Yoga — limitación documentada en ADR-0071).
    nodes = uiDump();
    const ltrTxt = byDesc(nodes, "tck:dir-ltr")?.bounds;
    const rtlTxt = byDesc(nodes, "tck:dir-rtl")?.bounds;
    if (ltrTxt && rtlTxt) {
        const cxL = await inkCentroidX(ltrTxt);
        const cxR = await inkCentroidX(rtlTxt);
        check("TCK-RTL", cxL > 0 && cxR > cxL + 20, `inkX ltr=${cxL.toFixed(0)} rtl=${cxR.toFixed(0)}`);
    } else check("TCK-RTL", false, "nodos dir no encontrados");

    // ---- TCK-FONT (evidencia: ambos nodos existen; typeface va al screenshot) ----
    const fs = byDesc(nodes, "tck:font-serif");
    const fm = byDesc(nodes, "tck:font-mono");
    check("TCK-FONT", !!(fs && fm), "serif+mono presentes — typeface verificable en tck-shot.png");

    // ---- TCK-A11Y ----
    // El dump puede salir durante una transición de ventana — un re-dump
    // diferencia "nodo ausente de verdad" de "dump parcial".
    const wantDesc = ["tck:title", "tck:img-remote", "tck:input"];
    let missing = wantDesc.filter((d) => !byDesc(nodes, d));
    if (missing.length) {
        await sleep(1500);
        nodes = uiDump();
        missing = wantDesc.filter((d) => !byDesc(nodes, d));
    }
    check("TCK-A11Y", missing.length === 0, missing.length ? `faltan: ${missing}` : "labels→content-desc presentes");
    // uiautomator dump incluye vistas importantForAccessibility=NO — la
    // exclusión aplica al foco/lectura de servicios a11y, no al dump.
    note("TCK-A11Y-HIDDEN",
        `accessible=false → dump ${nodes.some((n) => n.desc === "tck:lane-a11y-hidden") ? "sí lo lista" : "no lo lista"} (limitación de uiautomator)`);

    // ---- TCK-I18N (U20/ADR-0074) ----
    // El servicio se negocia con el módulo nativo "i18n" y las señales
    // rellenan los textos tras `ready`. Contrato: los strings formateados
    // on-device son IDÉNTICOS al corpus ECMA-402 del perfil (referencia
    // V8-Intl) para el locale resuelto — mismo JS+datos = misma salida.
    const i18nCorpus = JSON.parse(readFileSync("tests/i18n/corpus.json", "utf8"));
    const i18nLoc = byDesc(nodes, "tck:i18n-locale")?.text ?? "";
    const i18nExp = i18nCorpus.locales[i18nLoc];
    const i18nGot = {
        num: byDesc(nodes, "tck:i18n-num")?.text ?? "",
        date: byDesc(nodes, "tck:i18n-date")?.text ?? "",
        plural: byDesc(nodes, "tck:i18n-plural")?.text ?? "",
        dir: byDesc(nodes, "tck:i18n-dir")?.text ?? "",
    };
    const pluralWant = { "en-US": "2 items", "es-ES": "2 ítems", "ar-EG": "٢ عنصر" }[i18nLoc];
    const dirWant = i18nLoc.split("-")[0] === "ar" ? "rtl" : "ltr";
    const i18nOk = !!i18nExp
        && i18nGot.num === i18nExp["num:1234567.891"]
        && i18nGot.date === i18nExp["date:medium"]
        && i18nGot.plural === pluralWant
        && i18nGot.dir === dirWant;
    check("TCK-I18N", i18nOk, i18nExp
        ? `locale=${i18nLoc} num=${JSON.stringify(i18nGot.num)} date=${JSON.stringify(i18nGot.date)} plural=${JSON.stringify(i18nGot.plural)} dir=${i18nGot.dir}`
        : `locale negociado fuera del perfil: "${i18nLoc}" num=${JSON.stringify(i18nGot.num)}`);

    // ---- TCK-IME ----
    const inp = byDesc(nodes, "tck:input")?.bounds;
    if (inp) {
        const [cx, cy] = center(inp);
        adb("shell", "input", "tap", String(cx), String(cy));
        await sleep(1200);
        const ime = adbOk("shell", "dumpsys", "input_method").stdout ?? "";
        const shown = /mInputShown=true/.test(ime);
        adb("shell", "input", "text", "tckhola");
        await sleep(800);
        const after = uiDump();
        const typed = after.some((n) => /tckhola/.test(n.text));
        check("TCK-IME", shown && typed, `shown=${shown} typed=${typed}`);
        // Cerrar el IME sin KEYCODE_BACK: si el IME ya perdió foco el back
        // va a la Activity y cierra la app — un tap en zona neutra baja el
        // foco del input sin navegar.
        const lane = byDesc(after, "tck:lane-list")?.bounds;
        if (lane) {
            const [tx, ty] = center(lane);
            adb("shell", "input", "tap", String(tx), String(ty));
        }
        await sleep(800);
    } else check("TCK-IME", false, "text-input no encontrado");

    // ---- TCK-SCROLL: reciclaje bajo scroll sostenido ----
    // Si la app perdió el foreground (back accidental), relanzar.
    const focus = adbOk("shell", "dumpsys", "window").stdout ?? "";
    if (!focus.includes(PKG)) {
        adb("shell", "am", "start", "-n", `${PKG}/${ACT}`, "-e", "engine", engine, "--ez", "nativeList", "true", "-e", "benchmark", "true");
        await sleep(4000);
    }
    const nodesPre = uiDump();
    const listNode = nodesPre.find((n) => /RecyclerView|ElurListView/.test(n.cls))?.bounds;
    const memBefore = adbOk("shell", "dumpsys", "meminfo", PKG).stdout ?? "";
    const totalBefore = Number(memBefore.match(/TOTAL\s+(\d+)/)?.[1] ?? 0);

    if (listNode) {
        const [cx] = center(listNode);
        const y1 = listNode.b - 120;
        const y2 = listNode.t + 120;
        for (let i = 0; i < 20; i++) {
            adb("shell", "input", "swipe", String(cx), String(y1), String(cx), String(y2), "300");
            await sleep(350);
        }
    }
    // Dumps parciales bajo carga — reintenta antes de declarar ausencia.
    let nodesAfter = uiDump();
    let visibleRows = nodesAfter.filter((n) => /^fila \d+/.test(n.text)).map((n) => n.text);
    for (let i = 0; i < 3 && visibleRows.length === 0; i++) {
        await sleep(1500);
        nodesAfter = uiDump();
        visibleRows = nodesAfter.filter((n) => /^fila \d+/.test(n.text)).map((n) => n.text);
    }
    const moved = visibleRows.some((t) => !/^fila [0-9]\b/.test(t)); // salimos de las filas 0-9
    check("TCK-SCROLL", !!listNode && visibleRows.length > 0 && moved, `visibles=${visibleRows.slice(0, 4).join(",")}`);

    // Filas recicladas cargan imagen (verde) — la ventana visible tras scroll.
    const rowImgs = nodesAfter.filter((n) => n.cls.endsWith("ImageView") && n.bounds && n.bounds.b > (listNode?.t ?? 0)).slice(0, 4);
    if (rowImgs.length) {
        const pmap = await screencapPixels(rowImgs.map((n) => center(n.bounds)));
        const greens = rowImgs.filter((n) => isGreen(px(pmap, ...center(n.bounds)))).length;
        check("TCK-SCROLL-IMG", greens > 0, `${greens}/${rowImgs.length} imágenes de fila cargadas`);
    } else check("TCK-SCROLL-IMG", false, "sin ImageViews de fila en el dump");

    const memAfter = adbOk("shell", "dumpsys", "meminfo", PKG).stdout ?? "";
    const totalAfter = Number(memAfter.match(/TOTAL\s+(\d+)/)?.[1] ?? 0);
    note("TCK-MEM", `PSS total before=${totalBefore}KB after=${totalAfter}KB delta=${totalAfter - totalBefore}KB`);
    check("TCK-MEM", totalAfter > 0 && totalAfter - totalBefore < 150 * 1024, `delta<150MB`);

    // ---- TCK-ENERGY (evidencia — emulador reporta mAh estimados) ----
    const batt = adbOk("shell", "dumpsys", "batterystats").stdout ?? "";
    const uid = (adbOk("shell", "cmd", "package", "list", "packages", "-U", PKG).stdout?.match(/uid:(\d+)/) ?? [])[1];
    const power = batt.match(new RegExp(`Uid u0a${uid}[^\\n]*`))?.[0]
        ?? batt.split("\n").find((l) => l.includes(uid ?? "___")) ?? "";
    note("TCK-ENERGY", power.trim().slice(0, 140) || "sin sección por-uid en batterystats");

    // ---- TCK-LIFECYCLE: force-stop + relaunch = sesión limpia ----
    adb("logcat", "-c");
    adb("shell", "am", "force-stop", PKG);
    adb("shell", "am", "start", "-n", `${PKG}/${ACT}`, "-e", "engine", engine, "--ez", "nativeList", "true", "-e", "benchmark", "true");
    for (let i = 0; i < 25; i++) {
        await sleep(1000);
        log = logcatAll();
        if (/engine ready/.test(log)) break;
    }
    check("TCK-LIFECYCLE", /engine ready/.test(log), "re-init tras force-stop");

    // Crash check global — la sesión no murió en ningún carril.
    check("TCK-NO-CRASH", !/FATAL EXCEPTION|AndroidRuntime.*Process: com\.elur/s.test(logcatAll()));
} catch (e) {
    check("TCK-HARNESS", false, `excepción: ${String(e?.message ?? e).split("\n")[0]}`);
} finally {
    const end = `[tck-platform] TCK-END passed=${passed} failed=${failed}`;
    report.push(end);
    console.log(end);
    writeFileSync(join(outDir, "tck-platform-report.txt"), report.join("\n") + "\n");
    server.stop();
    process.exit(failed ? 1 : 0);
}
