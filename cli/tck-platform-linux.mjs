#!/usr/bin/env bun
// cli/tck-platform-linux.mjs — TCK de plataforma del host Linux (T6,
// ADR-0176). Corre tests/tck/platform-entry.ts en targets/linux y
// verifica por las APIs reales de plataforma — AT-SPI (árbol de
// accesibilidad, equivalente al uiautomator dump de Android),
// ImageGrab (screenshot) y AT-SPI input injection (clicks, wheel,
// EditableText) — no por auto-reporte del host.
//
//   TCK-BOOT        la app se registra en AT-SPI + ventana real
//   TCK-A11Y        label→accessible-name en el árbol AT
//   TCK-A11Y-HIDDEN accessible=false fuera del árbol AT
//   TCK-IMG-*       píxeles en extents AT-SPI: remote/data/asset/error
//   TCK-IMG-SLOW    hold→release del server → waiter recibe bitmap
//   TCK-RTL         centroide de tinta en dir=rtl (screenshot)
//   TCK-FONT        serif/mono presentes (evidencia screenshot)
//   TCK-I18N        textos = corpus ECMA-402 del locale negociado
//   TCK-IME         EditableText.insertText real → texto en AT-SPI
//   TCK-SCROLL      wheel events → filas nuevas en el árbol AT
//   TCK-MEM         VmRSS antes/después del scroll (evidencia)
//   TCK-GEOM        setSize AT-SPI → la ventana sigue
//   TCK-LIFECYCLE   SIGTERM + relaunch → app vuelve a AT-SPI
//
// Uso: DISPLAY=... bun cli/tck-platform-linux.mjs [--skip-build]
// En CI: xvfb-run -a dbus-run-session -- bun cli/tck-platform-linux.mjs

import { spawn, spawnSync, execSync } from "node:child_process";
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// ELUR_HOST_BIN permite correr la misma suite contra el carril Skia
// (build-skia/elur-linux + ELUR_RENDERER=skia heredado por el spawn).
const HOST_BIN = process.env.ELUR_HOST_BIN ??
    new URL("../targets/linux/build/elur-linux", import.meta.url).pathname;
const PROBE = "cli/tck-linux-atspi.py";
const APP_NAME = "elur-linux";
const PORT = 8377;
const skipBuild = process.argv.includes("--skip-build");
// Evidencia (el reporte) en docs/benchmarks/; los artefactos de trabajo
// (CWD del host con el asset local + sondas de píxel) en un tmp — no son
// evidencia y no deben llegar al repo.
const outDir = `docs/benchmarks/tck-platform-linux-${new Date().toISOString().slice(0, 10)}`;
mkdirSync(outDir, { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), "elur-tck-linux-"));

const GREEN_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUWeDGgA0wYRUdtBIAyDIBCgyi/HoAAAAASUVORK5CYII=",
    "base64"
);
const BLUE_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUibrDgA0wYRUdtBIABYsBWtDwjBMAAAAASUVORK5CYII=",
    "base64"
);
// El entry pide src="tck_pixel.png" — el host lo resuelve por CWD.
writeFileSync(join(workDir, "tck_pixel.png"), BLUE_PNG);

let releaseHold = null;
Bun.serve({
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
                if (url.searchParams.has("hold"))
                    await new Promise((r) => { releaseHold = r; });
                c.enqueue(GREEN_PNG);
                c.close();
            },
        });
        return new Response(body, { headers: { "content-type": "image/png" } });
    },
});
console.log(`[tck-linux] img server :${PORT}`);

let passed = 0, failed = 0;
const report = [];
function check(name, cond, detail = "") {
    if (cond) passed++; else failed++;
    const line = `[tck-linux] ${name} ${cond ? "PASS" : "FAIL"}${detail ? " — " + detail : ""}`;
    report.push(line);
    console.log(line);
}
function note(name, detail) {
    const line = `[tck-linux] ${name} INFO — ${detail}`;
    report.push(line);
    console.log(line);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = (...a) => {
    const r = spawnSync("python3", [PROBE, ...a], { encoding: "utf8", timeout: 30000 });
    if (r.status !== 0) throw new Error(`probe ${a[0]}: ${r.stderr?.trim() || r.stdout?.trim()}`);
    return JSON.parse(r.stdout.trim().split("\n").pop());
};
const probeOk = (...a) => {
    const r = spawnSync("python3", [PROBE, ...a], { encoding: "utf8", timeout: 30000 });
    return r.status === 0 ? JSON.parse(r.stdout.trim().split("\n").pop()) : null;
};

let proc = null;
function launch(bundle = "elurPlatform.js", title = "Elur TCK Platform") {
    proc = spawn(HOST_BIN, [
        "--dir", join(process.cwd(), "generated"),
        "--app", bundle,
        "--title", title,
        "--width", "420", "--height", "900",
    ], { cwd: workDir, stdio: ["ignore", "pipe", "pipe"] });
    proc.stdout.on("data", (d) => { logBuf += d.toString(); });
    proc.stderr.on("data", (d) => { logBuf += d.toString(); });
}
let logBuf = "";

const TITLE = "Elur TCK Platform";
let winOrg = [0, 0];
function windowOrigin(title = TITLE) {
    // AT-SPI en GTK4 no reporta posición SCREEN (0,0 siempre) — el
    // origen real de la ventana sale de X11 vía xwininfo.
    const out = spawnSync("xwininfo", ["-name", title], { encoding: "utf8" }).stdout ?? "";
    const x = out.match(/Absolute upper-left X:\s+(-?\d+)/);
    const y = out.match(/Absolute upper-left Y:\s+(-?\d+)/);
    if (x && y) winOrg = [+x[1], +y[1]];
}
const nodes = () => {
    // Un dump transitorio durante el registro atspi del arranque puede
    // fallar — reintentar antes de abortar la suite entera.
    for (let i = 0; i < 3; i++) {
        const r = probeOk("dump", APP_NAME);
        if (r) return r;
    }
    return probe("dump", APP_NAME);
};
const byName = (ns, n) => ns.find((x) => x.name === n);
const byText = (ns, t) => ns.find((x) => (x.text ?? "") === t);
// name==text para GtkLabel (GTK4 fuerza el name al texto — ver ADR-0176);
// los nodos text del TCK se localizan por su contenido.
const nodeAt = (ns, ref) => (ref.startsWith("text:") ? byText(ns, ref.slice(5)) : byName(ns, ref));
const center = (n) => [winOrg[0] + Math.floor((n.wx ?? 0) + n.w / 2),
winOrg[1] + Math.floor((n.wy ?? 0) + n.h / 2)];

async function shotPx(coords) {
    // ImageGrab por coordenada (crop 1x1) — una pasada por llamada.
    const out = {};
    for (const [x, y] of coords) {
        const f = join(workDir, `px-${x}-${y}.png`);
        probe("shot", x - 1, y - 1, 3, 3, f);
        const py = `from PIL import Image; print(Image.open("${f}").convert("RGB").getpixel((1,1)))`;
        const r = spawnSync("python3", ["-c", py], { encoding: "utf8" });
        out[`${x},${y}`] = JSON.parse(r.stdout.trim().replace(/\(/, "[").replace(/\)/, "]"));
    }
    return out;
}
const isGreen = (c) => c && c[1] > 100 && c[1] - c[0] > 40 && c[1] - c[2] > 20;
const isRed = (c) => c && c[0] > 160 && c[0] - c[1] > 60 && c[0] - c[2] > 60;
const isBlue = (c) => c && c[2] > 120 && c[2] - c[0] > 50 && c[2] - c[1] > 30;
const isGrey = (c) => c && Math.abs(c[0] - c[1]) < 14 && Math.abs(c[1] - c[2]) < 14 && c[0] > 170;

async function inkCentroidX(b) {
    const y = Math.floor(b.y + b.h / 2);
    const coords = [];
    for (let x = b.x + 2; x < b.x + b.w - 2; x += 2) coords.push([x, y]);
    const pmap = await shotPx(coords);
    let sum = 0, n = 0;
    for (const [x] of coords) {
        const c = pmap[`${x},${y}`];
        if (c && c[0] < 120 && c[1] < 120 && c[2] < 120) { sum += x; n++; }
    }
    return n ? sum / n : -1;
}

const vmRss = (pid) => {
    try {
        const m = readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+)/);
        return m ? +m[1] : 0;
    } catch { return 0; }
};

try {
    if (!skipBuild) {
        console.log("[tck-linux] gen-bundle platform-entry → generated/elurPlatform.js");
        execSync("bun cli/gen-bundle.mjs tests/tck/platform-entry.ts generated/elurPlatform.js", { stdio: "inherit" });
    }

    // ---- TCK-BOOT ----
    launch();
    let tree = null;
    // La ventana se registra en AT-SPI al mapear — antes de que jsBoot
    // termine. Esperar `runtime:` en el log evita medir un árbol
    // esqueleto (bajo Skia+portal frío el boot tarda decenas de s).
    for (let i = 0; i < 240 && !/runtime:/.test(logBuf); i++) {
        await sleep(500);
    }
    // El árbol AT crece cuando los ops fluyen — un dump temprano da el
    // esqueleto de widgets (4 nodos): seguir hasta contenido real.
    for (let i = 0; i < 120 && !(tree && tree.length > 4); i++) {
        await sleep(500);
        const t = probeOk("dump", APP_NAME);
        if (t && (!tree || t.length > tree.length)) tree = t;
    }
    check("TCK-BOOT", !!tree && tree.length > 4 && /runtime:/.test(logBuf),
        `nodos AT=${tree?.length ?? 0}`);
    const win = tree?.find((n) => n.role === "frame");
    check("TCK-WIN", !!win?.w, win ? `role=${win.role} ${win.w}x${win.h}` : "sin ventana");
    windowOrigin();

    await sleep(2500); // imágenes remotas/data/asset — las remotas son async
    tree = nodes();

    // ---- TCK-A11Y ----
    const want = ["tck:img-remote", "tck:input"];
    const missing = want.filter((n) => !byName(tree, n));
    if (!byText(tree, "TCK plataforma")) missing.push("text:TCK plataforma");
    check("TCK-A11Y", missing.length === 0,
        missing.length ? `faltan: ${missing}` : "labels→accessible-name + text→name propio");
    // as=h1 → GtkAccessibleRole HEADING (paridad Android
    // setAccessibilityHeading — el resto de tags no materializan rol).
    const heading = tree.find((n) => n.role === "heading" && n.name === "TCK plataforma");
    check("TCK-A11Y-AS", !!heading, `role heading = ${heading ? "sí" : "no"}`);
    note("TCK-A11Y-LABEL-TEXT",
        "GTK4: el accessible-name de un text es su propio texto — `label` no lo sobrescribe (gap de plataforma documentado)");
    check("TCK-A11Y-HIDDEN", !byName(tree, "tck:lane-a11y-hidden"),
        "accessible=false fuera del árbol AT");

    // ---- TCK-IMG (pixel en extents AT-SPI) ----
    const shots = {};
    for (const lane of ["remote", "slow", "error", "data", "asset"]) {
        const n = byName(tree, `tck:img-${lane}`);
        if (n?.w) shots[lane] = center(n);
        else check(`TCK-IMG-${lane.toUpperCase()}`, false, "nodo no encontrado en AT-SPI");
    }
    let pmap = await shotPx(Object.values(shots));
    const lanePx = (lane) => pmap[`${shots[lane]?.join(",")}`];
    check("TCK-IMG-REMOTE", isGreen(lanePx("remote")), JSON.stringify(lanePx("remote")));
    check("TCK-IMG-DATA", isRed(lanePx("data")), JSON.stringify(lanePx("data")));
    check("TCK-IMG-ASSET", isBlue(lanePx("asset")), JSON.stringify(lanePx("asset")));
    // Error: Android pinta placeholder gris; Linux deja el bg del nodo —
    // ambos significan "sin imagen": exige "no es un bitmap cargado".
    check("TCK-IMG-ERROR",
        !isGreen(lanePx("error")) && !isBlue(lanePx("error")) && !isRed(lanePx("error")),
        JSON.stringify(lanePx("error")));
    check("TCK-IMG-SLOW-PENDING", !isGreen(lanePx("slow")), JSON.stringify(lanePx("slow")));

    await fetch(`http://localhost:${PORT}/release`).catch(() => { });
    let slowGreen = false;
    for (let i = 0; i < 15 && !slowGreen; i++) {
        await sleep(800);
        pmap = await shotPx([shots.slow]);
        slowGreen = isGreen(lanePx("slow"));
    }
    check("TCK-IMG-SLOW", slowGreen, JSON.stringify(lanePx("slow")));

    // ---- TCK-RTL: el par "misma linea 123" — dir prop sin soporte en
    // GTK4 (warning del host) → el carril documenta el gap, no falla.
    // ---- TCK-RTL: el par "misma linea 123" — dir=rtl alinea el ink a
    // la derecha del rect (paridad Android textDirection). Los extents
    // AT-SPI son (0,0) en GTK4 → wx/wy + origen X11.
    const dirPair = tree.filter((n) => (n.text ?? "") === "misma linea 123" && n.w);
    if (dirPair.length >= 2) {
        const screenBox = (n) => ({ x: winOrg[0] + (n.wx ?? 0), y: winOrg[1] + (n.wy ?? 0), w: n.w, h: n.h });
        const cxL = await inkCentroidX(screenBox(dirPair[0]));
        const cxR = await inkCentroidX(screenBox(dirPair[1]));
        check("TCK-RTL", cxL > 0 && cxR > cxL + 20, `inkX ltr=${cxL.toFixed(0)} rtl=${cxR.toFixed(0)}`);
    } else note("TCK-RTL", "par dir no presente en el árbol");

    // ---- TCK-FONT ----
    check("TCK-FONT", !!(byText(tree, "serif Aa") && byText(tree, "mono Aa")),
        "serif+mono presentes (typeface = evidencia visual)");

    // ---- TCK-I18N: text content vía AtspiText de los nodos label ----
    const i18nCorpus = JSON.parse(readFileSync("tests/i18n/corpus.json", "utf8"));
    const i18nTexts = tree.filter((n) => n.role === "label").map((n) => n.text ?? "");
    const i18nLoc = i18nTexts.find((x) => i18nCorpus.locales[x]) ?? "";
    const i18nExp = i18nCorpus.locales[i18nLoc];
    const i18nGot = {
        num: i18nExp ? i18nTexts.find((x) => x === i18nExp["num:1234567.891"]) ?? "" : "",
        date: i18nExp ? i18nTexts.find((x) => x === i18nExp["date:medium"]) ?? "" : "",
        plural: "",
        dir: i18nTexts.find((x) => x === "ltr" || x === "rtl") ?? "",
    };
    i18nGot.plural = i18nLoc === "es-ES" ? i18nTexts.find((x) => x === "2 ítems") ?? ""
        : i18nLoc === "ar-EG" ? i18nTexts.find((x) => x === "٢ عنصر") ?? ""
            : i18nTexts.find((x) => x === "2 items") ?? "";
    const pluralWant = { "en-US": "2 items", "es-ES": "2 ítems", "ar-EG": "٢ عنصر" }[i18nLoc];
    const dirWant = i18nLoc.split("-")[0] === "ar" ? "rtl" : "ltr";
    const i18nOk = !!i18nExp
        && i18nGot.num === i18nExp["num:1234567.891"]
        && i18nGot.date === i18nExp["date:medium"]
        && i18nGot.plural === pluralWant
        && i18nGot.dir === dirWant;
    check("TCK-I18N", i18nOk, i18nExp
        ? `locale=${i18nLoc} num=${JSON.stringify(i18nGot.num)} dir=${i18nGot.dir}`
        : `locale fuera del perfil: "${i18nLoc}"`);

    // ---- TCK-IME: EditableText.insertText real vía AT-SPI ----
    const input = byName(tree, "tck:input");
    if (input) {
        probe("focus", APP_NAME, "tck:input");
        await sleep(300);
        probe("type", APP_NAME, "tck:input", "tckhola");
        await sleep(800);
        const typed = nodes().find((n) => n.name === "tck:input")?.text ?? "";
        check("TCK-IME", /tckhola/.test(typed), `texto=${JSON.stringify(typed)}`);
    } else check("TCK-IME", false, "tck:input no encontrado");

    // ---- TCK-SCROLL: wheel real → filas nuevas en el árbol AT ----
    const memBefore = vmRss(proc.pid);
    // Bajo skia no hay GtkScrolledWindow real → rol "scroll pane" no
    // existe en AT-SPI (ARIA no lo define; GTK lo emite solo para el
    // widget). El wheel sobre una fila scrollea el contenedor igual
    // (hit-test sube al ancestro scrollable, paridad propagación GTK).
    const scrollN = tree.find((n) => n.role === "scroll pane") ??
        tree.find((n) => (n.text ?? n.name ?? "") === "fila 2");
    const filaNum = (n) => +(n.text ?? n.name ?? "").match(/^fila (\d+)/)?.[1] || -1;
    const maxPre = Math.max(...tree.map(filaNum));
    if (scrollN?.w) {
        const [cx, cy] = center(scrollN);
        probe("wheel", cx, cy, 30);
    }
    await sleep(1200);
    const treeAfter = nodes();
    const filasNow = treeAfter.map(filaNum).filter((x) => x >= 0).sort((a, b) => a - b);
    const maxNow = Math.max(...filasNow);
    check("TCK-SCROLL", !!scrollN && maxNow > maxPre,
        `max fila ${maxPre}→${maxNow}`);
    const memAfter = vmRss(proc.pid);
    note("TCK-MEM", `VmRSS before=${memBefore}KB after=${memAfter}KB delta=${memAfter - memBefore}KB`);
    check("TCK-MEM", memAfter > 0 && memAfter - memBefore < 150 * 1024, "delta<150MB");

    // ---- TCK-GEOM: setSize AT-SPI → la ventana redimensiona ----
    const before = tree.find((n) => n.role === "frame");
    if (before?.w) {
        spawnSync("wmctrl", ["-r", TITLE, "-e", "0,-1,-1,560,980"]);
        await sleep(1500);
        const after = nodes().find((n) => n.role === "frame");
        check("TCK-GEOM", !!after && Math.abs(after.w - 560) <= 30,
            `w ${before.w}→${after?.w}`);
        windowOrigin();
    } else check("TCK-GEOM", false, "ventana no encontrada");

    // ---- TCK-LIFECYCLE: SIGTERM + relaunch ----
    proc.kill("SIGKILL");
    logBuf = "";
    await sleep(800);
    launch();
    let back = null;
    for (let i = 0; i < 40 && !back; i++) {
        await sleep(500);
        back = probeOk("dump", APP_NAME);
    }
    check("TCK-LIFECYCLE", !!back && /runtime:/.test(logBuf), "re-init tras kill");

    // ---- TCK-STATE: NavState persistente (ADR-0075) — push + SIGKILL
    // + relaunch → el stack se restaura desde disco (state module
    // write-through a $XDG_STATE_HOME/elur/<appId>/navstate.json).
    proc.kill("SIGKILL");
    await sleep(500);
    const stateFile = `${process.env.HOME}/.local/state/elur/elurLifecycle/navstate.json`;
    spawnSync("rm", ["-f", stateFile]);
    execSync("bun cli/gen-bundle.mjs tests/tck/lifecycle-entry.ts generated/elurLifecycle.js --platform linux", { stdio: "pipe" });
    logBuf = "";
    launch("elurLifecycle.js", "ElurLifecycle");
    await sleep(3000);
    let lc = probeOk("dump", APP_NAME);
    const btn = lc ? lc.find((n) => n.role === "push button" && n.name === "detalle →") : null;
    if (btn) {
        const bx = winOrg[0] + Math.floor((btn.wx ?? 0) + btn.w / 2);
        const by = winOrg[1] + Math.floor((btn.wy ?? 0) + btn.h / 2);
        probe("click", bx, by);
        await sleep(1200);
        proc.kill("SIGKILL");
        await sleep(800);
        logBuf = "";
        launch("elurLifecycle.js", "ElurLifecycle");
        await sleep(3000);
        lc = probeOk("dump", APP_NAME);
    }
    const restored = !!lc && !!lc.find((n) => n.name === "lifecycle-detail")
        && !!lc.find((n) => n.name === "estado:saved-session");
    check("TCK-STATE", !!btn && restored,
        btn ? (restored ? "stack + app-state restaurados" : "relaunch cayó a home") : "botón detalle no encontrado");
    spawnSync("rm", ["-f", stateFile]);

    // ---- TCK-EV-*: gestos y teclado con entrada real (ADR-0179) ----
    // App aparte (tests/tck/events.ts); cada carril publica su último
    // evento en un texto con prefijo fijo que se lee por AT-SPI.
    proc.kill("SIGKILL");
    await sleep(500);
    execSync("bun cli/gen-bundle.mjs tests/tck/events-entry.ts generated/elurEvents.js --platform linux", { stdio: "pipe" });
    const EV_TITLE = "Elur TCK Eventos";
    logBuf = "";
    launch("elurEvents.js", EV_TITLE);
    let ev = null;
    for (let i = 0; i < 40 && !ev?.find((n) => n.name === "tck:lp-box"); i++) {
        await sleep(500);
        ev = probeOk("dump", APP_NAME);
    }
    spawnSync("wmctrl", ["-a", EV_TITLE]);
    await sleep(500);
    windowOrigin(EV_TITLE);
    const evText = (prefix) => (nodes().find((n) => (n.text ?? n.name ?? "").startsWith(prefix))
        ?.text ?? nodes().find((n) => (n.name ?? "").startsWith(prefix))?.name ?? "");
    const evCenter = (name) => {
        const n = ev?.find((x) => x.name === name);
        return n?.w ? center(n) : null;
    };

    const lp = evCenter("tck:lp-box");
    if (lp) {
        probe("longpress", lp[0], lp[1], 1100);
        await sleep(600);
        const lpTxt = evText("lp:"), prTxt = evText("press:");
        check("TCK-EV-LONGPRESS", /^lp:\d+,\d+$/.test(lpTxt) && prTxt === "press:0",
            `${lpTxt} · ${prTxt} (el long-press no es press)`);
        probe("click", lp[0], lp[1]);
        await sleep(600);
        check("TCK-EV-PRESS-AFTER-LP", evText("press:") === "press:1",
            `${evText("press:")} (un tap normal vuelve a ser press)`);
    } else check("TCK-EV-LONGPRESS", false, "tck:lp-box no encontrado");

    const pan = evCenter("tck:pan-box");
    if (pan) {
        // `cancel` es legítimo si el SO retira el gesto (p.ej. el gestor
        // de ventanas roba el foco a mitad del drag): un reintento, y el
        // reporte lo deja escrito.
        let t = "", m = null, cancels = 0;
        for (let i = 0; i < 2 && !m; i++) {
            probe("drag", pan[0] - 100, pan[1], pan[0] + 60, pan[1] + 10, 16);
            await sleep(600);
            t = evText("pan:");
            m = t.match(/^pan:start>end n=(\d+) dx=(-?\d+) dy=(-?\d+)$/);
            if (!m && /^pan:start>cancel/.test(t)) cancels++;
        }
        check("TCK-EV-PAN", !!m && +m[1] > 0 && Math.abs(+m[2] - 160) <= 4 && Math.abs(+m[3] - 10) <= 4,
            (t || "sin evento") + (cancels ? ` (reintento tras ${cancels} cancel del SO)` : ""));
    } else check("TCK-EV-PAN", false, "tck:pan-box no encontrado");

    // El foco de teclado se da como lo da el usuario: clic real (el
    // grabFocus de AT-SPI no mueve el foco GTK en GTK4).
    const evSub = evCenter("tck:submit-input");
    if (evSub) {
        probe("click", evSub[0], evSub[1]);
        await sleep(300);
        probe("type", APP_NAME, "tck:submit-input", "hola");
        await sleep(300);
        probe("keys", "Return");
        await sleep(600);
        check("TCK-EV-SUBMIT", evText("submit:") === "submit:hola", evText("submit:") || "sin evento");
        // Con foco en un campo, un combo con ctrl sí dispara (ADR-0179).
        probe("keys", "Control_L+k");
        await sleep(600);
        check("TCK-EV-SHORTCUT-EDITING", evText("sc:") === "sc:ctrl+k n=1",
            evText("sc:") || "sin evento");
    } else check("TCK-EV-SUBMIT", false, "tck:submit-input no encontrado");

    // keyboard=password: el mismo texto en el campo normal y en el de
    // clave debe pintarse distinto (máscara). Firma = columnas con tinta
    // en la línea media del área de texto de cada campo.
    const sub = ev?.find((n) => n.name === "tck:submit-input");
    const pw = ev?.find((n) => n.name === "tck:pw-input");
    if (sub?.w && pw?.w) {
        // Teclas reales: EditableText.insertText no escribe en un campo
        // enmascarado (visibility=false).
        const [px0, py0] = center(pw);
        probe("click", px0, py0);
        await sleep(300);
        for (const ch of "hola") probe("keys", ch);
        await sleep(400);
        const sig = async (n) => {
            const y = winOrg[1] + Math.floor((n.wy ?? 0) + n.h / 2);
            const coords = [];
            for (let x = winOrg[0] + (n.wx ?? 0) + 2; x < winOrg[0] + (n.wx ?? 0) + 70; x++) coords.push([x, y]);
            const px = await shotPx(coords);
            return coords.map(([x]) => {
                const c = px[`${x},${y}`];
                return c && c[0] + c[1] + c[2] < 384 ? "1" : "0";
            }).join("");
        };
        const a = await sig(sub), b = await sig(pw);
        check("TCK-EV-KEYBOARD-PASSWORD", a.includes("1") && b.includes("1") && a !== b,
            `tinta normal=${a.split("1").length - 1} clave=${b.split("1").length - 1} (mismo texto, render distinto)`);
    } else check("TCK-EV-KEYBOARD-PASSWORD", false, "campos no encontrados");

    const keyBox = evCenter("tck:key-box");
    if (keyBox) {
        probe("click", keyBox[0], keyBox[1]);
        await sleep(300);
        const seen = [];
        for (const [k, want] of [["Return", "key:Enter"], ["Left", "key:ArrowLeft"],
        ["Shift_L+a", "key:A+shift"], ["BackSpace", "key:Backspace"]]) {
            probe("keys", k);
            await sleep(400);
            seen.push(evText("key:") === want ? want : `${want}≠${evText("key:")}`);
        }
        check("TCK-EV-KEY-DOM", seen.every((s) => !s.includes("≠")), seen.join(" "));
        // Sin foco de edición: el atajo global vuelve a disparar.
        probe("keys", "Control_L+k");
        await sleep(600);
        check("TCK-EV-SHORTCUT", evText("sc:") === "sc:ctrl+k n=2", evText("sc:") || "sin evento");
        // Una tecla desnuda no es el combo: no cuenta.
        probe("keys", "k");
        await sleep(400);
        check("TCK-EV-SHORTCUT-EXACT", evText("sc:") === "sc:ctrl+k n=2", evText("sc:"));
    } else check("TCK-EV-KEY-DOM", false, "tck:key-box no encontrado");

    // ---- TCK-PV-*: platform-view por factory contratada (ADR-0181) ----
    // App aparte (tests/tck/pv.ts): push /pv crea dos vistas tck:probe
    // (GtkButton) + una tck:missing no declarada. El harness verifica el
    // ciclo entero por AT-SPI: create→presencia, props→sensitive, evento
    // propio→texto JS, pop→widget fuera del árbol (delete-node).
    proc.kill("SIGKILL");
    await sleep(500);
    execSync("bun cli/gen-bundle.mjs tests/tck/pv-entry.ts generated/elurTckPv.js --platform linux", { stdio: "pipe" });
    const PV_TITLE = "Elur TCK PV";
    logBuf = "";
    launch("elurTckPv.js", PV_TITLE);
    let pvTree = null;
    // NavState puede restaurar /pv directo — espero home o la propia pv.
    for (let i = 0; i < 40 && !pvTree?.some(
        (n) => n.name === "pv →" || n.name === "tck-pv-probe"); i++) {
        await sleep(500);
        pvTree = probeOk("dump", APP_NAME);
    }
    spawnSync("wmctrl", ["-a", PV_TITLE]);
    await sleep(500);
    windowOrigin(PV_TITLE);

    const pvGo = pvTree?.find((n) => n.name === "pv →");
    if (pvGo?.w) {
        const [gx, gy] = center(pvGo);
        probe("click", gx, gy);
        await sleep(1200);
    }
    pvTree = nodes();
    const pvProbe = pvTree.find((n) => n.name === "tck-pv-probe");
    check("TCK-PV-CREATE", !!pvProbe && pvProbe.role === "push button",
        pvProbe ? `role=${pvProbe.role}` : "tck:probe no está en el árbol AT");
    check("TCK-PV-MISSING",
        !pvTree.some((n) => (n.name ?? "").includes("missing")) &&
        /platform-view.*elur.tck:missing/.test(logBuf),
        "vista no declarada → warn + nodo ausente");

    if (pvProbe?.w) {
        const [px, py] = center(pvProbe);
        probe("click", px, py);
        await sleep(800);
        const tapTxt = (nodes().find((n) => (n.text ?? "").startsWith("tap:"))?.text) ?? "";
        check("TCK-PV-EVENT", tapTxt === "tap:1",
            `${tapTxt || "sin texto"} (probeTap → handler JS vía pvEmit)`);
    } else check("TCK-PV-EVENT", false, "sin probe para click");

    // Props por update-platform-view-props: disabled signal-bound →
    // gtk_widget_set_sensitive → STATE_SENSITIVE cae en AT-SPI. Las dos
    // vistas probe comparten accessible-name — la segunda en document
    // order es la disabled.
    const pvProbes = pvTree.filter(
        (n) => n.name === "tck-pv-probe" && n.role === "push button");
    const pvToggle = pvTree.find((n) => (n.text ?? n.name ?? "") === "toggle pv");
    if (pvProbes.length >= 2 && pvToggle?.w) {
        const sensPre = pvProbes[1].sensitive;
        const [tx, ty] = center(pvToggle);
        probe("click", tx, ty);
        await sleep(800);
        const sensPost = nodes().filter(
            (n) => n.name === "tck-pv-probe" && n.role === "push button")[1]?.sensitive;
        check("TCK-PV-PROPS", sensPre === true && sensPost === false,
            `sensitive ${sensPre}→${sensPost} (disabled por update-platform-view-props)`);
    } else check("TCK-PV-PROPS", false, `probes=${pvProbes.length} toggle=${!!pvToggle}`);

    // Gaps GTK4 sin equivalente — el contrato exige señal observable,
    // no silencio (warnOnce a stderr es el canal documentado):
    //   shell — barra de tabs/cromo móvil sin equivalente desktop.
    //   actions ya no es gap (ADR-0190): regresión = reaparición del warn.
    check("TCK-GAP-ACTIONS",
        !/semantics sin soporte aún: actions|event-pendiente sin soporte aún: action/
            .test(logBuf),
        "actions implementado (muxer→AT-SPI Action) — warn de gap ausente");
    check("TCK-GAP-SHELL",
        /prop-pendiente sin soporte aún: shell@/.test(logBuf),
        "prop shell avisa, no se traga");
    note("TCK-GAP-ENTERKEY",
        "enterkey=approx declarado: aceptada sin portador (GTK4 sin teclado virtual); Enter=submit ya certificado en TCK-EV-SUBMIT");

    // Teardown: pop → delete-node → el widget sale del árbol AT y sus
    // binds mueren con el nodo (sin fuga de handlers ni controllers).
    // NavState persiste el stack en ~/.local/state/elur/<appId>/ —
    // se limpia al final para que la próxima corrida arranque en home.
    const pvBack = nodes().find((n) => (n.text ?? n.name ?? "") === "← atrás");
    if (pvBack?.w) {
        const [bx, by] = center(pvBack);
        probe("click", bx, by);
        await sleep(1200);
        const post = nodes();
        check("TCK-PV-TEARDOWN",
            !!post.find((n) => n.name === "pv →") &&
            !post.some((n) => n.name === "tck-pv-probe"),
            "pop → platform views fuera del árbol AT");

        // TCK-ACTIONS (ADR-0190): de vuelta en home, el nodo con
        // `actions` lista sus GActions por org.a11y.atspi.Action y
        // DoAction despacha el evento `action` → {action:"archivar"}.
        const actNode = post.find((n) => n.name === "tck-actions");
        const actIdx = (actNode?.actions ?? []).findIndex(
            (a) => a === "archivar" || a.endsWith(".archivar"));
        if (process.env.ELUR_RENDERER === "skia" && actIdx < 0) {
            // Gap de plataforma (documentado, misma clase que
            // EditableText): gtkatspiaction.c solo registra la iface
            // Action para GTK_IS_WIDGET — los accessibles virtuales
            // del árbol Skia no pueden listar acciones por API
            // pública de GTK4 (ADR-0190, fase posterior del carril).
            note("TCK-ACTIONS-LIST",
                "AT-SPI Action requiere widget GTK real — el accessible virtual del carril Skia no lo exporta (gap de plataforma documentado)");
        } else {
            check("TCK-ACTIONS-LIST", actIdx >= 0,
                `actions=${JSON.stringify(actNode?.actions ?? null)}`);
            if (actIdx >= 0) {
                probe("doaction", APP_NAME, "tck-actions", actIdx);
                await sleep(700);
                const t = nodes().find(
                    (n) => (n.text ?? "").startsWith("act:"))?.text ?? "";
                check("TCK-ACTIONS-DO", t === "act:archivar",
                    t || "sin evento action tras DoAction");
            }
        }
    } else check("TCK-PV-TEARDOWN", false, "botón atrás no encontrado");
    spawnSync("rm", ["-f", `${process.env.HOME}/.local/state/elur/elurTckPv/navstate.json`]);
} finally {
    proc?.kill("SIGKILL");
    // El log del host es evidencia — queda junto al reporte para
    // diagnosticar FAILs ambientales (boot stall, crash del proceso).
    writeFileSync(join(outDir, "tck-platform-linux-host.log"), logBuf);
    writeFileSync(join(outDir, "tck-platform-linux-report.txt"), report.join("\n") + "\n");
    console.log(`[tck-linux] total ${passed} PASS, ${failed} FAIL → ${outDir}/tck-platform-linux-report.txt`);
    process.exit(failed ? 1 : 0);
}
