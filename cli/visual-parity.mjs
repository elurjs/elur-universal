#!/usr/bin/env node
// visual-parity — runner de paridad geométrica web ↔ Android (docs §3.16).
//
// Renderiza la MISMA app en Chromium (Playwright) y en un dispositivo
// Android con la traza activa, recoge los rects de cada nodo por su id
// del Display List (`data-elur-id` en web, `[rect]` de ElurTrace en
// Android — mismo idMap del reconciler, invariante ADR-0019) y los
// compara en unidades lógicas. El reloj se fija igual en ambos:
// `?__now=<ms>` en la URL web, `-e now <ms>` en el intent.
//
//   bun cli/visual-parity.mjs --url http://localhost:3418/ \
//       --asset elurMareas.js --now 1700000000000 \
//       [--config examples/mareas/elur.app.json] [--package <id.dev>] \
//       [--viewport 390x844] [--density 3] [--tol 1] [--text-w-tol 8] \
//       [--shots out/] [--serial <adb-id>] [--web-only] \
//       [--golden file.json | --write-golden file.json]
//
//   bun cli/visual-parity.mjs --url … --matrix [--golden-dir tests/golden] \
//       [--perceptual] [--serial <adb-id>]
//
// Salida: tabla de divergencias + ids ausentes en cada lado; exit 1 si
// alguna diferencia supera la tolerancia. Con --shots guarda capturas
// lado a lado (web.png / android.png). --web-only + --golden compara los
// rects web contra una baseline commiteada (CI por PR); --write-golden
// la regenera tras un cambio visual intencional.
//
// --matrix (ADR-0154): la paridad deja de ser un punto — corre la misma
// comparación sobre los ejes ambientales del MATRIX de abajo (viewports
// 320/390/768, dark, RTL, fontScale). Cada eje se aplica en ambos lados
// cuando existe equivalente (web: viewport/colorScheme/dir; Android:
// wm density / uimode night / force_rtl / system font_scale). Los ejes
// sin equivalente web (fontScale — CSS no tiene) corren Android-only y
// se validan como respuesta del host, no como paridad: el gate es que
// el layout REACCIONE (una app que ignora fontScale es un bug a11y).
// --golden-dir emite/verifica golden-<lane>.json por carril (CI).
// --perceptual añade diff de píxeles web.png↔android.png normalizado a
// tamaño lógico (métrica informativa — el gate sigue siendo geométrico).
// --screens /,/ruta/… repite cada carril en varias pantallas: web navega
// a `new URL(screen, --url)`; Android arranca por deeplink VIEW
// `<scheme>://app<screen>` y Linux por `--deeplink` — el scheme se lee
// de `elur.app.json` (--config) o se fuerza con --scheme. En pantallas
// deeplink los ids nativos≠web (SSR renumera, el host continúa la
// secuencia del stack): el runner realinea por estructura DFS
// (parity-align.mjs, ADR-0161) y descuenta hijos absorbidos por
// `button` nativos (`absorbidos=N`).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { alignNativeToWeb } from "./parity-align.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : dflt;
};
const flag = (name) => args.includes(`--${name}`);

const url = opt("url", null);
const now = opt("now", null);
const tol = Number(opt("tol", "1"));
const textWTol = Number(opt("text-w-tol", "8"));
const [vw, vh] = (opt("viewport", "390x844")).split("x").map(Number);
const serial = opt("serial", null);
// El host dev instala con el applicationId del elur.app.json + ".dev" —
// --config lo deriva y evita lanzar un paquete obsoleto de otra app.
const cfgPath = opt("config", null);
const cfgJson = (() => {
    if (!cfgPath) return null;
    try { return JSON.parse(readFileSync(cfgPath, "utf8")); } catch { return null; }
})();
const cfgPkg = cfgJson?.applicationId ? `${cfgJson.applicationId}.dev` : null;
// Scheme de deeplinks del manifiesto (elur.app.json `scheme`) — el host
// despacha <scheme>://app/<ruta> → __elur_deeplink → router.push.
const deepScheme = opt("scheme", cfgJson?.scheme ?? "elur");
const pkg = opt("package", cfgPkg ?? "com.elur.mareas.dev");
const activity = opt("activity", "com.elur.universal.MainActivity");
const asset = opt("asset", "elurApp.js");
// Lane Linux (targets/linux): el host GTK corre en la máquina (o bajo
// xvfb en CI) y vuelca rects [rect] por stderr con --trace — mismo
// formato que ElurTrace de logcat.
const useLinux = flag("linux");
const linuxBin = opt("linux-bin", "targets/linux/build/elur-linux");
const linuxDir = opt("linux-dir", "generated");
const shotsDir = opt("shots", null);
const webOnly = flag("web-only");
const goldenPath = opt("golden", null);
const writeGolden = opt("write-golden", null);
const settleMs = Number(opt("settle", "2500"));
const matrix = flag("matrix");
const goldenDir = opt("golden-dir", null);
const perceptual = flag("perceptual");
// Pantallas extra: rutas de la app — web las resuelve sobre --url,
// Android las abre por deeplink `elur://app<ruta>` (VIEW intent, los
// extras appAsset/trace/now se leen en onCreate igual). Sin --screens
// corre la pantalla inicial sola.
const screens = (opt("screens", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const screenTag = (s) => {
    if (!s) return "home";
    const t = s.replace(/\W+/g, "-").replace(/^-|-$/g, "");
    return t || "home";
};
// Presupuesto de diff perceptual (% de píxeles que difieren >umbral).
// Off por defecto (métrica informativa); --perceptual-tol la convierte
// en gate.
const perceptualTol = opt("perceptual-tol", null);

// Carriles de la matriz (ADR-0154). `axes:"android"` = eje sin
// equivalente web — el carril verifica la respuesta del host contra su
// propia baseline, no la paridad web↔android.
const MATRIX = [
    { name: "vp-320x640", viewport: [320, 640] },
    { name: "vp-390x844", viewport: [390, 844] },
    { name: "vp-768x1024", viewport: [768, 1024] },
    { name: "dark", dark: true },
    { name: "rtl", rtl: true },
    { name: "font-1.3", fontScale: 1.3, axes: "android" },
    { name: "font-2.0", fontScale: 2.0, axes: "android" },
];

if (!url) {
    console.error("uso: visual-parity.mjs --url <http://…> [--asset elurApp.js] [--now ms] [--tol 1] [--shots dir]");
    process.exit(2);
}

const adbRaw = (a) => spawnSync("adb", [...(serial ? ["-s", serial] : []), ...a], {
    // timeout: `adb logcat`/`am` ESPERAN dispositivo cuando no hay —
    // sin timeout el runner cuelga en vez de reportar el carril.
    encoding: "utf8", maxBuffer: 64 << 20, timeout: 30_000,
});

const adb = (a) => {
    const r = adbRaw(a);
    if (r.error) throw r.error;
    return r.stdout ?? "";
};

/** ¿Hay un dispositivo adb conectado? (rápido — sin esperar al server) */
function hasDevice() {
    const r = spawnSync("adb", [...(serial ? ["-s", serial] : []), "get-state"], {
        encoding: "utf8", timeout: 10_000,
    });
    return (r.stdout ?? "").trim() === "device";
}

/** Rects web por data-elur-id: [l,t,w,h] CSS-px = unidades lógicas. */
async function collectWeb(lane = {}, screen = null) {
    const { chromium } = await import("@playwright/test");
    const exe = existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
    const browser = await chromium.launch({ executablePath: exe });
    try {
        const [lw, lh] = lane.viewport ?? [vw, vh];
        const page = await browser.newPage({
            viewport: { width: lw, height: lh },
            ...(lane.dark ? { colorScheme: "dark" } : {}),
        });
        let u = screen ? new URL(screen, url).href : url;
        if (now !== null) u += (u.includes("?") ? "&" : "?") + `__now=${now}`;
        await page.goto(u, { waitUntil: "networkidle" });
        if (lane.rtl) {
            // dir=rtl en <html> — los nodos sin prop `direction`
            // explícita heredan la dirección ambiente, igual que
            // force_rtl en Android. Post-goto: en addInitScript el
            // documentElement todavía no existe y queda en no-op.
            await page.evaluate(() => { document.documentElement.dir = "rtl"; });
        }
        await page.waitForTimeout(settleMs);
        const rects = await page.evaluate(() => {
            const out = {};
            for (const el of document.querySelectorAll("[data-elur-id]")) {
                const r = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                if (cs.display === "none" || cs.visibility === "hidden") continue;
                // Coords relativas al padre elur-id más cercano — un
                // drift acumulado del ancestro (métricas de fuente,
                // barra de estado) no contamina al hijo.
                const par = el.parentElement?.closest("[data-elur-id]");
                const pr = par ? par.getBoundingClientRect() : { left: 0, top: 0 };
                out[el.getAttribute("data-elur-id")] = {
                    rect: [r.left - pr.left, r.top - pr.top, r.width, r.height]
                        .map((v) => Math.round(v * 10) / 10),
                    type: el.getAttribute("data-elur-type") || "",
                    parent: par ? par.getAttribute("data-elur-id") : null,
                };
            }
            return out;
        });
        if (shotsDir) await page.screenshot({ path: resolve(shotsDir, `web${lane.name ? "-" + lane.name : ""}${screen ? "-" + screenTag(screen) : ""}.png`) });
        return rects;
    } finally {
        await browser.close();
    }
}

/**
 * Aplica el ambiente del carril al dispositivo. Devuelve el restore a
 * ejecutar al terminar el carril. Sin dispositivo lanza — el caller lo
 * convierte en skip del carril Android.
 */
function applyAndroidLane(lane) {
    const restore = [];
    // Todos los carriles normalizan densidad al ancho lógico del carril
    // web (lane.viewport ?? default) — sin esto la comparación mezcla
    // geometrías: el panel corre a su dpi nativo y la web a vw CSS-px.
    // Restore: el Override density previo si existía, no `wm density
    // reset` (que cae a la física y borra un ajuste del usuario).
    const den = adb(["shell", "wm", "density"]);
    const prev = den.match(/Override density:\s*(\d+)/) ?? den.match(/Physical density:\s*(\d+)/);
    const hadOverride = /Override density/.test(den);
    const size = adb(["shell", "wm", "size"]).match(/(\d+)x(\d+)/);
    if (!size || !prev) throw new Error("wm size/density no respondió — ¿adb device?");
    const laneW = (lane.viewport ?? [vw])[0];
    const dpi = Math.round((Number(size[1]) * 160) / laneW);
    adb(["shell", "wm", "density", String(dpi)]);
    restore.push(hadOverride
        ? ["shell", "wm", "density", String(prev[1])]
        : ["shell", "wm", "density", "reset"]);
    if (lane.dark) {
        const was = adb(["shell", "cmd", "uimode", "night"]).trim();
        adb(["shell", "cmd", "uimode", "night", "yes"]);
        restore.push(["shell", "cmd", "uimode", "night", /yes/.test(was) ? "yes" : "no"]);
    }
    if (lane.rtl) {
        // force_rtl_direction = dev option real ("Force RTL layout"); en
        // emuladores ≥35 no propaga a todas las apps — el extra `rtl` del
        // intent fija container.layoutDirection y ejerce el mismo
        // camino (layoutDirection → direction Yoga) que un locale RTL.
        const was = adb(["shell", "settings", "get", "global", "force_rtl_direction"]).trim();
        adb(["shell", "settings", "put", "global", "force_rtl_direction", "1"]);
        restore.push(["shell", "settings", "put", "global", "force_rtl_direction", was === "1" ? "1" : "0"]);
    }
    if (lane.fontScale) {
        const was = adb(["shell", "settings", "get", "system", "font_scale"]).trim();
        adb(["shell", "settings", "put", "system", "font_scale", String(lane.fontScale)]);
        restore.push(["shell", "settings", "put", "system", "font_scale", /^\d/.test(was) ? was : "1.0"]);
    }
    return () => { for (const r of restore) try { adb(r); } catch { } };
}

/** Rects Android: último bloque `[rect] begin…end` del logcat ElurTrace. */
function collectAndroid(lane = {}, screen = null) {
    if (!hasDevice()) throw new Error("sin dispositivo adb conectado");
    const undo = applyAndroidLane(lane);
    try {
        // --ez = boolean, --el = long — `-e` pasa strings (default silencioso)
        // y los cortos -ez/-el mal-parsean en algunos `am` del sistema.
        const extras = ["--es", "appAsset", asset, "--ez", "trace", "true"];
        if (now !== null) extras.push("--el", "now", String(now));
        if (lane.rtl) extras.push("--ez", "rtl", "true");
        // Pantalla distinta de la inicial: deeplink VIEW `<scheme>://app<ruta>`
        // — el host despacha __elur_deeplink → router.push (ADR-0013) y
        // los extras appAsset/trace/now se leen en onCreate igual que en
        // el arranque simple.
        const startArgs = screen
            ? ["shell", "am", "start", "-a", "android.intent.action.VIEW",
                "-d", `${deepScheme}://app${screen}`, "-n", `${pkg}/${activity}`, ...extras]
            : ["shell", "am", "start", "-n", `${pkg}/${activity}`, ...extras];
        const dump = () => {
            const log = adb(["logcat", "-d", "-s", "ElurTrace:I"]);
            const blocks = [];
            let cur = null;
            for (const line of log.split("\n")) {
                if (line.includes("[rect] begin")) cur = {};
                else if (cur && line.includes("[rect] end")) { blocks.push(cur); cur = null; }
                else if (cur) {
                    const m = line.match(/\[rect\] id=(\d+) p=(-?\d+) ([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
                    if (m) cur[m[1]] = {
                        rect: [Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])],
                        parent: m[2] === "-1" ? null : m[2],
                    };
                }
            }
            return blocks;
        };
        // Firma degenerada: hojas con alguna dimensión a 0 (medidas
        // caídas al latch a main expirado — "measureNode timeout"). La
        // forma dominante en el emulador CI es h=0: un text con ancho
        // fijado por el padre colapsa solo en alto, así que contar solo
        // 0×0 estrictos subestima el fallo.
        const degenerateRatio = (block) => {
            const vals = Object.values(block);
            if (vals.length < 10) return 0;
            const zeros = vals.filter((v) => v.rect[2] === 0 || v.rect[3] === 0).length;
            return zeros / vals.length;
        };
        // Sesión limpia: los extras trace/now solo se leen en onCreate —
        // un am start sobre activity viva caería en onNewIntent sin ellos.
        // `pm clear` borra el estado persistido (kv/tema) — las mediciones
        // deben correr sobre el estado inicial, no sobre lo que dejó el
        // usuario en la sesión anterior (solo el primer arranque del lane).
        const launch = (clean) => {
            adb(["shell", "am", "force-stop", pkg]);
            if (clean) {
                try { adb(["shell", "pm", "clear", pkg]); } catch { /* perfil sin permiso — continuar */ }
            }
            adb(["logcat", "-c"]);
            // `am start` reporta "Error type 3" / "does not exist" en su
            // output y aun así puede salir 0 — sin chequeo el lane cae
            // ~40 s después en "[rect] no apareció" sin la causa real.
            const start = adbRaw(startArgs);
            const startOut = `${start.stdout ?? ""}\n${start.stderr ?? ""}`;
            if (start.error) throw start.error;
            if (/\bError\b|does not exist|unable to resolve/i.test(startOut))
                throw new Error(`am start falló: ${startOut.trim().split("\n").pop()}`);
            spawnSync("sleep", [String(Math.max(2, settleMs / 1000))]);
            // Un bloque "lleno" (≥10 nodos) NO implica sano: en el
            // emulador CI la primera pasada sale con medidas a 0 y las
            // rondas de re-medida del renderer (pendingZero →
            // requestLeafRemeasure) emiten bloques [rect] sucesivos que
            // convergen — hay que seguir leyendo hasta el último
            // estable, no quedarse con el primero. Presupuesto: 20
            // releídas × 2 s ≈ 40 s, con salida anticipada si la ratio
            // degenerada lleva 5 releídas (~10 s) sin mejorar.
            let blocks = dump();
            let stagnant = 0;
            let prevRatio = 1;
            for (let t = 0; t < 20; t++) {
                const lastBlock = blocks[blocks.length - 1];
                const full = blocks.length > 0 && Object.keys(lastBlock).length >= 10;
                const ratio = full ? degenerateRatio(lastBlock) : 1;
                if (full && ratio < 0.3) break;
                if (full) {
                    if (ratio < prevRatio - 0.001) stagnant = 0;
                    else if (++stagnant >= 5) break;
                    prevRatio = ratio;
                }
                spawnSync("sleep", ["2"]);
                blocks = dump();
            }
            return blocks;
        };
        let blocks = launch(true);
        let last = blocks[blocks.length - 1];
        for (let attempt = 0; attempt < 2 && last && degenerateRatio(last) >= 0.3; attempt++) {
            console.log(`[parity] ${Math.round(degenerateRatio(last) * 100)}% nodos degenerados — warm restart ${attempt + 1}/2 (settle 20s)`);
            spawnSync("sleep", ["20"]);
            blocks = launch(false);
            last = blocks[blocks.length - 1];
        }
        if (shotsDir) {
            const png = spawnSync("adb", [...(serial ? ["-s", serial] : []), "exec-out", "screencap", "-p"]);
            if (png.stdout?.length) writeFileSync(resolve(shotsDir, `android${lane.name ? "-" + lane.name : ""}${screen ? "-" + screenTag(screen) : ""}.png`), png.stdout);
        }
        if (!blocks.length || (last && degenerateRatio(last) >= 0.3)) {
            // Fallo autodiagnóstico: sin el tail del logcat completo un
            // crash de la app, un extra mal pasado o medidas a 0 son
            // indistinguibles — el log de CI es la única fuente.
            let tail = "";
            try {
                tail = adb(["logcat", "-d", "-t", "120"]).split("\n")
                    .map((l) => `  | ${l}`).join("\n");
            } catch { /* logcat también roto — el error base basta */ }
            throw new Error((!blocks.length
                ? "[rect] no apareció en logcat — ¿app arrancada con -e trace true?"
                : `${Math.round(degenerateRatio(last) * 100)}% de nodos degenerados tras warm restarts — ¿measure latch expirado? (buscar 'measureNode timeout' en la cola)`) +
                (tail ? `\n  cola de logcat:\n${tail}` : ""));
        }
        return last;
    } finally {
        undo();
    }
}

if (shotsDir) mkdirSync(shotsDir, { recursive: true });

/**
 * Rects Linux: lanza el host GTK con --trace y recoge el último bloque
 * [rect] begin…end de stderr. El host necesita un display (X real o
 * xvfb-run). Screens por `--deeplink <scheme>://app<ruta>` (ADR-0161).
 */
function collectLinux(lane = {}, screen = null) {
    if (!existsSync(linuxBin)) throw new Error(`linux: binario no existe — ${linuxBin}`);
    const [w, h] = lane.viewport ?? [390, 844];
    const args = ["--dir", linuxDir, "--app", asset,
        "--width", String(w), "--height", String(h), "--trace"];
    if (now) args.push("--now", String(now));
    if (lane.rtl) args.push("--rtl");
    // Pantalla distinta de la inicial: --deeplink <scheme>://app<ruta>
    // — el host despacha __elur_deeplink tras eval (mismo corte que
    // dispatchDeepLink de Android: path+query, host ignorado).
    if (screen) args.push("--deeplink", `${deepScheme}://app${screen}`);
    // Carril dark: colorScheme() lee ELUR_SCHEME (portal/libadwaita
    // queda declarado — env es el override documentado del host).
    const env = { ...process.env };
    if (lane.dark) env.ELUR_SCHEME = "dark";
    // fontScale: el host lee text-scaling-factor de GNOME (a11y real);
    // el runner lo fija siempre para que el carril sea determinista —
    // 1.0 en carriles de paridad (web no tiene equivalente), el valor
    // del eje en los carriles font-*. Misma lógica que la densidad.
    env.ELUR_FONT_SCALE = lane.fontScale ? String(lane.fontScale) : "1";
    // kv ambient: el host persiste bajo XDG_DATA_HOME/elur/<app> — una
    // sesión previa con favoritos/tema haría al host divergir del SSR
    // web (que arranca limpio). Home aislado por run = estado fresco
    // determinista, mismo criterio que --now para el reloj.
    env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), "elur-parity-"));
    const settleSec = Math.ceil(settleMs / 1000) + 1;
    // `timeout` cierra el host tras el settle — el último bloque [rect]
    // ya está en stderr al salir.
    const r = spawnSync("timeout", ["--signal=TERM", String(settleSec), linuxBin, ...args], {
        encoding: "utf8", timeout: (settleSec + 15) * 1000,
        env,
    });
    const err = r.stderr ?? "";
    // stdout lleva el runtime line; stderr los [rect] y warns GLib.
    const blocks = [];
    let cur = null;
    for (const line of (err + "\n" + (r.stdout ?? "")).split("\n")) {
        if (line.includes("[rect] begin")) cur = {};
        else if (cur && line.includes("[rect] end")) { blocks.push(cur); cur = null; }
        else if (cur) {
            const m = line.match(/\[rect\] id=(\d+) p=(-?\d+) ([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/);
            if (m) cur[m[1]] = {
                rect: [Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])],
                parent: m[2] === "-1" ? null : m[2],
            };
        }
    }
    if (!blocks.length) {
        throw new Error("linux: [rect] no apareció — ¿host arrancó? " +
            err.split("\n").filter((l) => l.trim()).slice(-4).join(" | "));
    }
    return blocks[blocks.length - 1];
}

/** Compara rects web contra golden commiteado (modo CI --web-only). */
function compareGolden(web, goldenFile) {
    const golden = JSON.parse(readFileSync(resolve(goldenFile), "utf8"));
    const GTOL = Math.min(tol, 0.5);
    let diff = 0, added = 0, gone = 0;
    const rows = [];
    for (const [id, e] of Object.entries(web)) {
        const g = golden[id];
        if (!g) { added++; continue; }
        const d = e.rect.map((v, i) => Math.abs(v - g.rect[i]));
        if (d.some((v) => v > GTOL) || e.parent !== g.parent || e.type !== g.type) {
            diff++;
            rows.push(`  id=${id} ${e.type || "-"} web=[${e.rect}] golden=[${g.rect}] Δ=${d.map((v) => v.toFixed(1))}${e.parent !== g.parent ? " padre" : ""}${e.type !== g.type ? " tipo" : ""}`);
        }
    }
    for (const id of Object.keys(golden)) if (!web[id]) gone++;
    return { diff, added, gone, rows, nodes: Object.keys(web).length, gtol: GTOL };
}

/**
 * Comparación geométrica web↔android de un carril. Devuelve el veredicto
 * y las filas de divergencia — el caller decide imprimir/gatear.
 */
function compareRects(web, droid) {
    // La raíz (sin padre elur en ambos lados) ES el viewport: su alto
    // difiere siempre (barra de estado/áreas nativas del dispositivo) —
    // no es geometría de la app. Nodos flex-fill que tocan el borde
    // inferior absorben ese delta del viewport: su Δh ≈ vpDeltaH es
    // ambiental.
    const webRoot = Object.values(web).find((e) => e.parent === null);
    const droidRoot = Object.values(droid).find((e) => e.parent === null);
    const vpDeltaH = webRoot && droidRoot ? Math.abs(webRoot.rect[3] - droidRoot.rect[3]) : 0;

    // Hijas por nodo — una fila/compuesto hecha solo de textos hereda el
    // ruido de shaping de sus glifos: el Δw propio se traslada al borde
    // anclado (Δl≈Δw) y a la altura.
    const childrenOf = {};
    for (const [id, e] of Object.entries(web)) {
        if (e.parent) (childrenOf[e.parent] ??= []).push(e);
    }
    const TEXTISH = new Set(["text", "span", "button"]);
    const textOnly = (id) =>
        (childrenOf[id]?.length ?? 0) > 0 &&
        childrenOf[id].every((c) => TEXTISH.has(c.type));

    let divergent = 0, missingAndroid = 0, missingWeb = 0, skippedParent = 0, envDelta = 0;
    const rows = [];
    for (const [id, e] of Object.entries(web)) {
        const a = droid[id];
        if (!a) { missingAndroid++; continue; }
        // Solo comparo posición si ambos lados cuelgan del MISMO padre elur —
        // si la jerarquía difiere (wrappers sintéticos en un lado), el delta
        // sería ruido estructural, no geometría.
        const sameParent = e.parent === (a.parent === null ? null : String(a.parent));
        const textish = e.type === "text" || e.type === "span" || textOnly(id);
        const wTol = textish ? Math.max(tol, textWTol) : tol;
        const dl = Math.abs(e.rect[0] - a.rect[0]), dt = Math.abs(e.rect[1] - a.rect[1]);
        const dw = Math.abs(e.rect[2] - a.rect[2]), dh = Math.abs(e.rect[3] - a.rect[3]);
        // Ancla derecha/centrado: el Δw se traslada al borde — la parte de
        // Δl ya explicada por Δw es shaping heredado, no error de posición.
        const dlEff = textish ? Math.max(0, dl - dw) : dl;
        // Flex-fill ambiental: la diferencia de alto es exactamente la del
        // viewport — el nodo estira hasta el borde inferior en ambos lados.
        const envFill = vpDeltaH > 0 && Math.abs(dh - vpDeltaH) <= tol;
        const posBad = sameParent && (dlEff > tol || dt > tol);
        const bad = posBad || (dh > tol && !envFill) || dw > wTol;
        if (!sameParent) skippedParent++;
        if (envFill) envDelta++;
        if (bad) {
            divergent++;
            rows.push(`  id=${id} ${e.type || "-"} (p:${e.parent}→${a.parent}) web=[${e.rect}] android=[${a.rect.map((v) => v.toFixed(1))}] Δl=${dl.toFixed(1)} Δt=${dt.toFixed(1)} Δw=${dw.toFixed(1)} Δh=${dh.toFixed(1)}`);
        }
    }
    const missingWebIds = [];
    for (const id of Object.keys(droid)) {
        if (!web[id]) { missingWeb++; missingWebIds.push(id); }
    }
    return {
        divergent, missingAndroid, missingWeb, skippedParent, envDelta,
        vpDeltaH, rows, missingWebIds,
        web: Object.keys(web).length, android: Object.keys(droid).length,
    };
}

/**
 * Diff perceptual web↔android: normaliza la captura física de Android al
 * tamaño lógico del carril y cuenta píxeles que difieren >40/255 por
 * canal. Corre dentro de una página Playwright (canvas + ImageData) —
 * sin deps de PNG en Node. Devuelve {pct, diffPx, total} o null si no
 * hay ambas capturas.
 */
async function perceptualDiff(webPng, androidPng, w, h) {
    const { chromium } = await import("@playwright/test");
    const exe = existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
    const browser = await chromium.launch({ executablePath: exe });
    try {
        const page = await browser.newPage();
        return await page.evaluate(async ([w64, a64, W, H]) => {
            const load = (b64) => new Promise((res, rej) => {
                const img = new Image();
                img.onload = () => res(img);
                img.onerror = rej;
                img.src = "data:image/png;base64," + b64;
            });
            const [wi, ai] = await Promise.all([load(w64), load(a64)]);
            const draw = (img) => {
                const cv = document.createElement("canvas");
                cv.width = W; cv.height = H;
                const cx = cv.getContext("2d");
                cx.drawImage(img, 0, 0, W, H);
                return cx.getImageData(0, 0, W, H).data;
            };
            const A = draw(wi), B = draw(ai);
            let diffPx = 0;
            for (let i = 0; i < A.length; i += 4) {
                const d = Math.max(
                    Math.abs(A[i] - B[i]), Math.abs(A[i + 1] - B[i + 1]),
                    Math.abs(A[i + 2] - B[i + 2]), Math.abs(A[i + 3] - B[i + 3]));
                if (d > 40) diffPx++;
            }
            const total = W * H;
            return { diffPx, total, pct: (100 * diffPx) / total };
        }, [webPng.toString("base64"), androidPng.toString("base64"), w, h]);
    } finally {
        await browser.close();
    }
}

/** Un carril de la matriz: aplica ambiente, recoge, compara, reporta. */
async function runLane(lane, screen = null) {
    const tag = (lane.name ?? "base") + (screen ? `@${screenTag(screen)}` : "");
    const golden = goldenDir ? join(goldenDir, `golden-${tag}.json`) : null;
    const collectNative = useLinux ? collectLinux : collectAndroid;
    const nativeName = useLinux ? "linux" : "android";
    if (lane.axes === "android") {
        // Eje sin equivalente web (fontScale): verifica que el host
        // REACCIONA — baseline = la MISMA app relanzada sin el eje, no
        // otro carril de la matriz (comparar contra vp-320 daría diffs
        // de viewport espurios y el gate pasaría en falso).
        const base = collectNative({}, screen);
        const droid = collectNative(lane, screen);
        let changed = 0;
        for (const [id, a] of Object.entries(droid)) {
            const b = base[id];
            if (b && b.rect.some((v, i) => Math.abs(v - a.rect[i]) > tol)) changed++;
        }
        const total = Object.keys(droid).length;
        console.log(`[parity:${tag}] respuesta host: ${changed}/${total} nodos cambiaron de rect (vs baseline sin eje)`);
        if (changed === 0) {
            console.log(`[parity:${tag}] FAIL — el host ignoró el eje (a11y)`);
            return { lane: tag, fail: 1 };
        }
        return { lane: tag, fail: 0 };
    }
    const web = await collectWeb(lane, screen);
    if (webOnly || lane.webOnly) {
        if (golden && existsSync(golden)) {
            const g = compareGolden(web, golden);
            console.log(`[parity:${tag}] web↔golden: nodos=${g.nodes} divergentes=${g.diff} nuevos=${g.added} quitados=${g.gone} tol=±${g.gtol}`);
            for (const r of g.rows.slice(0, 40)) console.log(r);
            return { lane: tag, fail: g.diff + g.added + g.gone };
        }
        if (golden) {
            writeFileSync(golden, JSON.stringify(web, null, 1) + "\n");
            console.log(`[parity:${tag}] golden web → ${golden} (${Object.keys(web).length} nodos)`);
        } else {
            console.log(`[parity:${tag}] web: ${Object.keys(web).length} rects`);
        }
        return { lane: tag, fail: 0 };
    }
    const droid = collectNative(lane, screen);
    const al = screen ? alignNativeToWeb(web, droid) : { web, native: droid, absorbed: 0 };
    const r = compareRects(al.web, al.native);
    console.log(`[parity:${tag}] web=${r.web} ${nativeName}=${r.android} ` +
        `comunes=${r.web - r.missingAndroid} divergentes=${r.divergent} ` +
        `padre-distinto=${r.skippedParent} viewportΔ=${r.vpDeltaH.toFixed(1)} ` +
        `flex-fill=${r.envDelta} solo-web=${r.missingAndroid} ` +
        `solo-${nativeName}=${r.missingWeb}` +
        (al.absorbed ? ` absorbidos=${al.absorbed}` : "") +
        ` tol=±${tol} texto(w)=±${textWTol}`);
    for (const row of r.rows) console.log(row);
    if (perceptual && shotsDir) {
        const shotTag = (lane.name ? `-${lane.name}` : "") + (screen ? `-${screenTag(screen)}` : "");
        const wp = resolve(shotsDir, `web${shotTag}.png`);
        const ap = resolve(shotsDir, `android${shotTag}.png`);
        if (existsSync(wp) && existsSync(ap) && lane.viewport) {
            const d = await perceptualDiff(readFileSync(wp), readFileSync(ap), ...lane.viewport);
            const over = perceptualTol !== null && d.pct > Number(perceptualTol);
            console.log(`[parity:${tag}] perceptual: ${d.pct.toFixed(2)}% píxeles difieren (>40/255)` +
                (perceptualTol !== null ? ` tol=${perceptualTol}%${over ? " — SOBRE" : ""}` : ""));
            if (over) r.divergent++;
        }
    }
    return { lane: tag, fail: r.divergent, droid };
}

if (matrix) {
    if (goldenDir) mkdirSync(goldenDir, { recursive: true });
    if (perceptual && !shotsDir)
        console.log("[matrix] --perceptual sin --shots: no hay capturas que comparar — ignorado");
    let fails = 0, skipped = 0, runs = 0;
    const screenList = screens.length ? screens : [null];
    for (const lane of MATRIX) {
        for (const screen of screenList) {
            try {
                const r = await runLane(lane, screen);
                fails += r.fail ?? 0;
                runs++;
            } catch (e) {
                console.log(`[parity:${lane.name}${screen ? `@${screenTag(screen)}` : ""}] SKIP ${useLinux ? "linux" : "android"} — ${String(e.message ?? e).split("\n")[0]}`);
                skipped++;
            }
        }
    }
    console.log(`[matrix] ${MATRIX.length} carriles × ${screenList.length} pantalla(s) — fails=${fails} skips=${skipped}`);
    process.exit(fails ? 1 : 0);
}

const screenList = screens.length ? screens : [null];
let totalFail = 0;
for (const screen of screenList) {
    const web = await collectWeb({}, screen);
    const droid = webOnly ? null
        : useLinux ? collectLinux({}, screen) : collectAndroid({}, screen);
    const otherName = useLinux ? "linux" : "android";
    const stag = screen ? ` pantalla=${screen}` : "";

    if (writeGolden && screenList.length === 1) {
        // Baseline web para CI: id → rect+type+parent. Solo tiene sentido
        // con --now fijado — contenido dinámico rompe la comparación.
        writeFileSync(resolve(writeGolden), JSON.stringify(web, null, 1) + "\n");
        console.log(`[parity] golden web → ${writeGolden} (${Object.keys(web).length} nodos)`);
        if (webOnly) process.exit(0);
    }

    if (webOnly && !goldenPath) {
        console.log(`[parity]${stag} web: ${Object.keys(web).length} rects`);
        for (const [id, e] of Object.entries(web)) console.log(`  ${id} ${e.type || "-"} ${e.rect}`);
        continue;
    }

    if (webOnly && goldenPath) {
        // CI web: misma comparación pero contra la baseline — sin
        // tolerancia de shaping (mismo Chromium, misma fuente).
        const g = compareGolden(web, goldenPath);
        console.log(`[parity]${stag} web↔golden: nodos=${g.nodes} divergentes=${g.diff} nuevos=${g.added} quitados=${g.gone} tol=±${g.gtol}`);
        for (const r of g.rows.slice(0, 40)) console.log(r);
        totalFail += g.diff + g.added + g.gone;
        continue;
    }

    const al = screen ? alignNativeToWeb(web, droid) : { web, native: droid, absorbed: 0 };
    const r = compareRects(al.web, al.native);
    console.log(`[parity]${stag} web=${r.web} ${otherName}=${r.android} ` +
        `comunes=${r.web - r.missingAndroid} divergentes=${r.divergent} ` +
        `padre-distinto=${r.skippedParent} viewportΔ=${r.vpDeltaH.toFixed(1)} ` +
        `flex-fill=${r.envDelta} solo-web=${r.missingAndroid} ` +
        `solo-${otherName}=${r.missingWeb}` +
        (al.absorbed ? ` absorbidos=${al.absorbed}` : "") +
        ` tol=±${tol} texto(w)=±${textWTol}`);
    if (r.missingWebIds.length)
        console.log(`  [solo-${otherName}] ids: ${r.missingWebIds.join(",")}`);
    for (const row of r.rows) console.log(row);
    totalFail += r.divergent;
}
process.exit(totalFail ? 1 : 0);
