#!/usr/bin/env bun
// layout-oracle-web — certifica los `expect` del corpus de layout
// (tests/layout/corpus/*.json) contra Chromium real: los casos se
// escribieron "derivados de semántica flexbox de browser" y este runner
// lo verifica ejecutándolos como flexbox CSS de verdad.
//
//   bun cli/layout-oracle-web.mjs            # corre todo el corpus
//   bun cli/layout-oracle-web.mjs --verbose  # drift por nodo/propiedad
//   bun cli/layout-oracle-web.mjs --write    # regenera expect (auditar diff)
//
// L1 → CSS es 1:1 por diseño (ADR-0107): camelCase vale como CSS salvo
// los edges lógicos (marginStart → margin-inline-start …) y `flex` que
// se expande a grow/shrink/basis. Tolerancia ±0.5px (redondeo sub-píxel).
// Exit 1 si algún nodo difiere — las expect dejan de ser oráculo fiable.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const corpusDir = join(root, "tests/layout/corpus");
const webCorpusDir = join(root, "tests/layout/corpus-web");
const divergencesPath = join(corpusDir, "web-divergences.json");
const knownDivergences = existsSync(divergencesPath)
    ? JSON.parse(readFileSync(divergencesPath, "utf8"))
    : {};
const TOL = 0.5;
const verbose = process.argv.includes("--verbose");
const write = process.argv.includes("--write");

// Edges lógicos L1 → propiedad lógica CSS (siguen `direction` y el modo
// de escritura — Yoga hace lo propio en el oráculo nativo).
const LOGICAL = {
    marginStart: "margin-inline-start",
    marginEnd: "margin-inline-end",
    marginInlineStart: "margin-inline-start",
    marginInlineEnd: "margin-inline-end",
    paddingStart: "padding-inline-start",
    paddingEnd: "padding-inline-end",
    paddingInlineStart: "padding-inline-start",
    paddingInlineEnd: "padding-inline-end",
    borderInlineStartWidth: "border-inline-start-width",
    borderInlineEndWidth: "border-inline-end-width",
    insetInlineStart: "inset-inline-start",
    insetInlineEnd: "inset-inline-end",
    start: "inset-inline-start",
    end: "inset-inline-end",
};

// Props CSS sin unidad — `flex-shrink:0px` es inválido y el navegador
// descarta la declaración entera (sticky.json lo evidenció).
const UNITLESS = new Set([
    "flexGrow", "flexShrink", "opacity", "zIndex", "fontWeight",
    "lineHeight", "aspectRatio",
    "gridColumn", "gridRow", "gridColumnStart", "gridColumnEnd",
    "gridRowStart", "gridRowEnd",
]);

function styleToCss(style) {
    const out = [];
    for (const [k, v] of Object.entries(style ?? {})) {
        const css = LOGICAL[k] ?? k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        if (k === "flex" && typeof v === "number") {
            // L1 expande flex a grow=v shrink=1 basis=0 (ADR-0127)
            out.push(`flex-grow:${v}`, "flex-shrink:1", "flex-basis:0px");
            continue;
        }
        out.push(`${css}:${typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v}`);
    }
    return out.join(";");
}

// Props del IR → CSS equivalente en los casos corpus-web (ADR-0150:
// sticky es `position:sticky` + `top` = umbral; CSS resuelve el
// containing block sola).
function propsToCss(props) {
    const out = [];
    for (const [k, v] of Object.entries(props ?? {})) {
        if (k === "sticky") {
            if (v === false || v === null) continue;
            const thr = v === true ? 0 : Number(v);
            out.push(`position:sticky`, `top:${Number.isFinite(thr) ? thr : 0}px`);
        }
    }
    return out.join(";");
}

function caseToHtml(c) {
    const byId = new Map(c.nodes.map((n) => [n.id, n]));
    const rootNode = c.nodes.find((n) => !n.parent || !byId.has(n.parent));
    const html = new Map();
    const emit = (n) => {
        const kids = c.nodes.filter((x) => x.parent === n.id);
        const inner = kids.map(emit).join("");
        // El root no lleva size en `style` — viene de `c.root` (viewport del caso)
        const size = n === rootNode ? `width:${c.root.w}px;height:${c.root.h}px;` : "";
        // Yoga default flexDirection=column (CSS default es row) — L1 hereda Yoga
        const st = `display:flex;box-sizing:border-box;position:relative;flex-direction:column;${size}${styleToCss(n.style)};${propsToCss(n.props)}`;
        const scroll = n.scroll ? ` data-scroll="1"` : "";
        html.set(n.id, `<div data-nid="${n.id}"${scroll} style="${st}">${inner}</div>`);
        return html.get(n.id);
    };
    return `<!doctype html><body style="margin:0"><div style="position:absolute;left:0;top:0">${emit(rootNode)}</div></body>`;
}

const { chromium } = await import("@playwright/test");
const exe = existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
const browser = await chromium.launch({ executablePath: exe });

let pass = 0, fail = 0, known = 0, converged = 0;
const drift = {};
// corpus/ = casos Yoga (compartidos con el oráculo nativo);
// corpus-web/ = casos solo-Chromium — post-layout visual con scroll
// fijado (sticky ADR-0150); el oráculo nativo no puede ejecutarlos.
const corpusFiles = [
    ...readdirSync(corpusDir)
        .filter((x) => x.endsWith(".json") && !x.startsWith("web-"))
        .sort().map((f) => [corpusDir, f]),
    ...(existsSync(webCorpusDir)
        ? readdirSync(webCorpusDir)
            .filter((x) => x.endsWith(".json")).sort()
            .map((f) => [webCorpusDir, f])
        : []),
];
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    for (const [dir, f] of corpusFiles) {
        const doc = JSON.parse(readFileSync(join(dir, f), "utf8"));
        let changed = false;
        for (const c of doc.cases) {
            await page.setContent(caseToHtml(c));
            if (c.scrollY) {
                await page.evaluate((y) => {
                    document.querySelector("[data-scroll]").scrollTop = y;
                }, c.scrollY);
                // Sticky se resuelve en el commit del scroll — un frame
                // basta para que Chromium aplique la posición fijada.
                await page.evaluate(() => new Promise((r) =>
                    requestAnimationFrame(() => requestAnimationFrame(r))));
            }
            const got = await page.evaluate(() => {
                const box = document.querySelector("[data-nid]").parentElement
                    .getBoundingClientRect();
                const out = {};
                for (const el of document.querySelectorAll("[data-nid]")) {
                    const r = el.getBoundingClientRect();
                    out[el.dataset.nid] = [
                        r.left - box.left, r.top - box.top, r.width, r.height];
                }
                return out;
            });
            const rows = [];
            let caseFail = false;
            for (const [id, exp] of Object.entries(c.expect ?? {})) {
                const g = got[id];
                if (!g) {
                    rows.push(`    ${id}: ausente en Chromium (expect ${exp})`);
                    caseFail = true;
                    continue;
                }
                const d = exp.map((v, i) => Math.abs(v - g[i]));
                const dmax = Math.max(...d);
                if (dmax > TOL) {
                    caseFail = true;
                    rows.push(`    ${id}: expect=[${exp}] chromium=[${g.map((v) => v.toFixed(2))}] Δ=${dmax.toFixed(2)}`);
                    for (const [k] of Object.entries(c.nodes.find((n) => n.id === id)?.style ?? {})) {
                        drift[k] = (drift[k] ?? 0) + 1;
                    }
                }
            }
            if (write && caseFail) {
                for (const [id] of Object.entries(c.expect ?? {})) {
                    if (got[id]) c.expect[id] = got[id].map((v) => Math.round(v * 100) / 100);
                }
                changed = true;
            }
            const key = `${f}::${c.name}`;
            const known_ = knownDivergences[key];
            if (caseFail && known_) {
                known++;
                // ADR-0146: las fichas son {class, adr, note}; se tolera el
                // formato legado (string) para no romper mid-rebase.
                const note = typeof known_ === "string" ? known_ : `[${known_.class}/${known_.adr}] ${known_.note}`;
                console.log(`[web-oracle] KNOWN ${key} — ${note}`);
            } else if (caseFail) {
                fail++;
                console.log(`[web-oracle] FAIL ${key}`);
                if (verbose) for (const r of rows) console.log(r);
                else console.log(rows[0]);
            } else {
                if (knownDivergences[key]) {
                    converged++;
                    console.log(`[web-oracle] CONVERGED ${key} — ya converge con Chromium (quitar del manifiesto)`);
                }
                pass++;
                if (verbose) console.log(`[web-oracle] ok ${f} :: ${c.name}`);
            }
        }
        if (write && changed) {
            writeFileSync(join(dir, f), JSON.stringify(doc, null, 2) + "\n");
            console.log(`[web-oracle] ${f} — expect regenerados`);
        }
    }
} finally {
    await browser.close();
}

console.log(`[web-oracle] ${pass} ok, ${known} divergencias conocidas, ${converged} convergidas, ${fail} fail (tol=±${TOL}px)`);
if (Object.keys(drift).length) {
    console.log("[web-oracle] drift por propiedad:",
        Object.entries(drift).sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${k}×${v}`).join(" "));
}
process.exit(fail ? 1 : 0);
