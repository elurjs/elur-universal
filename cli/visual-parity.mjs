#!/usr/bin/env bun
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
// Salida: tabla de divergencias + ids ausentes en cada lado; exit 1 si
// alguna diferencia supera la tolerancia. Con --shots guarda capturas
// lado a lado (web.png / android.png). --web-only + --golden compara los
// rects web contra una baseline commiteada (CI por PR); --write-golden
// la regenera tras un cambio visual intencional.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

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
const cfgPkg = (() => {
    if (!cfgPath) return null;
    try {
        const id = JSON.parse(readFileSync(cfgPath, "utf8")).applicationId;
        return id ? `${id}.dev` : null;
    } catch { return null; }
})();
const pkg = opt("package", cfgPkg ?? "com.elur.universal.dev");
const activity = opt("activity", "com.elur.universal.MainActivity");
const asset = opt("asset", "elurApp.js");
const shotsDir = opt("shots", null);
const webOnly = flag("web-only");
const goldenPath = opt("golden", null);
const writeGolden = opt("write-golden", null);
const settleMs = Number(opt("settle", "2500"));

if (!url) {
    console.error("uso: visual-parity.mjs --url <http://…> [--asset elurApp.js] [--now ms] [--tol 1] [--shots dir]");
    process.exit(2);
}

const adb = (a) => {
    const cmd = ["adb", ...(serial ? ["-s", serial] : []), ...a];
    const r = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8", maxBuffer: 64 << 20 });
    if (r.error) throw r.error;
    return r.stdout ?? "";
};

/** Rects web por data-elur-id: [l,t,w,h] CSS-px = unidades lógicas. */
async function collectWeb() {
    const { chromium } = await import("@playwright/test");
    const exe = existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
    const browser = await chromium.launch({ executablePath: exe });
    try {
        const page = await browser.newPage({ viewport: { width: vw, height: vh } });
        const u = now !== null
            ? url + (url.includes("?") ? "&" : "?") + `__now=${now}`
            : url;
        await page.goto(u, { waitUntil: "networkidle" });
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
        if (shotsDir) await page.screenshot({ path: resolve(shotsDir, "web.png") });
        return rects;
    } finally {
        await browser.close();
    }
}

/** Rects Android: último bloque `[rect] begin…end` del logcat ElurTrace. */
function collectAndroid() {
    // Sesión limpia: los extras trace/now solo se leen en onCreate —
    // un am start sobre activity viva caería en onNewIntent sin ellos.
    // `pm clear` borra el estado persistido (kv/tema) — las mediciones
    // deben correr sobre el estado inicial, no sobre lo que dejó el
    // usuario en la sesión anterior.
    adb(["shell", "am", "force-stop", pkg]);
    try { adb(["shell", "pm", "clear", pkg]); } catch { /* perfil sin permiso — continuar */ }
    adb(["logcat", "-c"]);
    // --ez = boolean, --el = long — `-e` pasa strings (default silencioso)
    // y los cortos -ez/-el mal-parsean en algunos `am` del sistema.
    const extras = ["--es", "appAsset", asset, "--ez", "trace", "true"];
    if (now !== null) extras.push("--el", "now", String(now));
    adb(["shell", "am", "start", "-n", `${pkg}/${activity}`, ...extras]);
    spawnSync("sleep", [String(Math.max(2, settleMs / 1000))]);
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
    if (shotsDir) {
        const png = spawnSync("adb", [...(serial ? ["-s", serial] : []), "exec-out", "screencap", "-p"]);
        if (png.stdout?.length) writeFileSync(resolve(shotsDir, "android.png"), png.stdout);
    }
    if (!blocks.length) throw new Error("[rect] no apareció en logcat — ¿app arrancada con -e trace true?");
    return blocks[blocks.length - 1];
}

if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const web = await collectWeb();
const droid = webOnly ? null : collectAndroid();

if (writeGolden) {
    // Baseline web para CI: id → rect+type+parent. Solo tiene sentido con
    // --now fijado — contenido dinámico rompe la comparación.
    const flat = {};
    for (const [id, e] of Object.entries(web)) flat[id] = e;
    writeFileSync(resolve(writeGolden), JSON.stringify(flat, null, 1) + "\n");
    console.log(`[parity] golden web → ${writeGolden} (${Object.keys(flat).length} nodos)`);
    if (webOnly) process.exit(0);
}

if (webOnly && !goldenPath) {
    console.log(`[parity] web: ${Object.keys(web).length} rects`);
    for (const [id, e] of Object.entries(web)) console.log(`  ${id} ${e.type || "-"} ${e.rect}`);
    process.exit(0);
}

if (webOnly && goldenPath) {
    // CI web: misma comparación pero contra la baseline — sin tolerancia
    // de shaping (mismo Chromium, misma fuente: la geometría debe ser
    // estable a ±0.5px de redondeo).
    const golden = JSON.parse(readFileSync(resolve(goldenPath), "utf8"));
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
    console.log(`[parity] web↔golden: nodos=${Object.keys(web).length} divergentes=${diff} nuevos=${added} quitados=${gone} tol=±${GTOL}`);
    for (const r of rows.slice(0, 40)) console.log(r);
    process.exit(diff || added || gone ? 1 : 0);
}

// La raíz (sin padre elur en ambos lados) ES el viewport: su alto difiere
// siempre (barra de estado/áreas nativas del dispositivo) — no es
// geometría de la app. Nodos flex-fill que tocan el borde inferior
// absorben ese delta del viewport: su Δh ≈ vpDeltaH es ambiental.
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
    // Ancla derecha/centrado: el Δw se traslada al borde — la parte de Δl
    // ya explicada por Δw es shaping heredado, no error de posición.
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
for (const id of Object.keys(droid)) if (!web[id]) missingWeb++;

console.log(`[parity] web=${Object.keys(web).length} android=${Object.keys(droid).length} ` +
    `comunes=${Object.keys(web).length - missingAndroid} divergentes=${divergent} ` +
    `padre-distinto=${skippedParent} viewportΔ=${vpDeltaH.toFixed(1)} flex-fill=${envDelta} ` +
    `solo-web=${missingWeb} solo-android=${missingAndroid} ` +
    `tol=±${tol} texto(w)=±${textWTol}`);
for (const r of rows) console.log(r);
process.exit(divergent ? 1 : 0);
