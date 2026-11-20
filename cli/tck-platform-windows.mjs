#!/usr/bin/env bun
// cli/tck-platform-windows.mjs — TCK de plataforma del host Windows
// (ADR-0220). Corre tests/tck/platform-entry.ts en targets/windows
// dentro de una VM VirtualBox y verifica por las APIs reales de
// plataforma — UIA (árbol de accesibilidad, equivalente al uiautomator
// dump de Android y al AT-SPI de Linux), CopyFromScreen (píxeles) y
// mouse_event/SendKeys (input inyectado) — no por auto-reporte del host.
//
//   TCK-BOOT        ventana real + árbol UIA poblado
//   TCK-WIN         frame con extents
//   TCK-A11Y        label→Name en ControlView
//   TCK-A11Y-HIDDEN accessible=false fuera de ControlView
//   TCK-IMG-*       píxeles en BoundingRectangle: remote/data/asset/error
//   TCK-IMG-SLOW    hold→release del server → bitmap llega
//   TCK-RTL         rects de hijos en row dir=rtl vs ltr
//   TCK-FONT        serif/mono presentes
//   TCK-I18N        módulo i18n NO registrado en el host → gap declarado
//   TCK-IME         foco+SendKeys → ValuePattern.Value con el texto
//   TCK-SCROLL      wheel → filas nuevas en el árbol
//   TCK-MEM         WorkingSet antes/después del scroll
//   TCK-GEOM        MoveWindow → la ventana redimensiona
//   TCK-LIFECYCLE   kill + relaunch → app vuelve a UIA
//   TCK-STATE       NavState persistente (LOCALAPPDATA) → stack restaura
//   TCK-EV-*        longPress/press/shortcut/submit/key — pan sin
//                   deltas con input inyectado (gap documentado)
//
// Uso: bun cli/tck-platform-windows.mjs [--skip-build]
// Requiere: python3 cli/vm-job-server.py corriendo + agente guest
// vivo (powershell -w h -ep bypass -c "iex(irm http://10.0.2.2:8899/agent/<VM>)")
//
// Env: ELUR_VM (queue, def "WIN11R"), ELUR_VM_JOB (def http://localhost:8899),
//      ELUR_WIN_WORKDIR (def C:\Users\elur\fdtest),
//      ELUR_WIN_EXE (def <workdir>\elur-windows.exe)

import { spawnSync, execSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const VM = process.env.ELUR_VM ?? "WIN11R";
const JOBS = (process.env.ELUR_VM_JOB ?? "http://localhost:8899").replace(/\/$/, "");
const WDIR = process.env.ELUR_WIN_WORKDIR ?? "C:\\Users\\elur\\fdtest";
const EXE = process.env.ELUR_WIN_EXE ?? `${WDIR}\\elur-windows.exe`;
const PROBE_PS1 = `${WDIR}\\tck-windows-uia.ps1`;
const PORT = 8377;
const skipBuild = process.argv.includes("--skip-build");

const outDir = `docs/benchmarks/tck-platform-windows-${new Date().toISOString().slice(0, 10)}`;
mkdirSync(outDir, { recursive: true });

const GREEN_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUWeDGgA0wYRUdtBIAyDIBCgyi/HoAAAAASUVORK5CYII=",
    "base64"
);
const BLUE_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMUibrDgA0wYRUdtBIABYsBWtDwjBMAAAAASUVORK5CYII=",
    "base64"
);
// El entry pide src="tck_pixel.png" — el host lo resuelve por CWD.
const assetB64 = BLUE_PNG.toString("base64");

let releaseHold = null;
Bun.serve({
    port: PORT,
    // El ?hold del carril slow retiene la respuesta >10s — el default
    // de Bun (10s) aborta el stream y el BitmapImage nunca completa.
    idleTimeout: 240,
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
console.log(`[tck-win] img server :${PORT} (el guest llega por 10.0.2.2)`);

let passed = 0, failed = 0;
const report = [];
function check(name, cond, detail = "") {
    if (cond) passed++; else failed++;
    const line = `[tck-win] ${name} ${cond ? "PASS" : "FAIL"}${detail ? " — " + detail : ""}`;
    report.push(line);
    console.log(line);
}
function note(name, detail) {
    const line = `[tck-win] ${name} INFO — ${detail}`;
    report.push(line);
    console.log(line);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- transporte del job server ---
async function jsubmit(cmd) {
    const r = await fetch(`${JOBS}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vm: VM, cmd }),
    });
    return (await r.json()).id;
}
async function jfetch(id, timeout = 90) {
    const t = Date.now();
    while (Date.now() - t < timeout * 1000) {
        const r = await (await fetch(`${JOBS}/fetch/${VM}/${id}`)).text();
        if (r !== "<pending>") return r;
        await sleep(600);
    }
    return "<timeout>";
}
const g = async (cmd, timeout = 90) => jfetch(await jsubmit(cmd), timeout);

// --- probe UIA ---
const probe = async (...args) => {
    const quoted = args.map(a => `"${String(a).replace(/"/g, '""')}"`).join(" ");
    const out = await g(
        `powershell -ep bypass -file ${PROBE_PS1} ${quoted}`, 120);
    const lines = out.trim().split(/\r?\n/).filter(Boolean);
    return JSON.parse(lines[lines.length - 1]);
};
const probeOk = async (...args) => {
    try { return await probe(...args); } catch { return null; }
};

async function syncFile(rel, dst) {
    await g(`powershell -c "Invoke-WebRequest '${JOBS.replace("localhost", "10.0.2.2")}/files/${rel}' -OutFile '${dst}' -TimeoutSec 60"`, 90);
}

let appPid = 0;
async function launch(bundle = "elurPlatform.js", title = "Elur TCK Platform") {
    await kill();
    await g(`powershell -c "Set-Location '${WDIR}'; ` +
        `Start-Process '${EXE}' -ArgumentList '--app','${bundle}','--title','${title}' -WindowStyle Hidden; ` +
        `Start-Sleep -Seconds 5; (Get-Process elur-windows).Id"`, 60);
    const out = await g(`powershell -c "(Get-Process elur-windows -ErrorAction SilentlyContinue).Id"`, 30);
    appPid = +(out.trim().split(/\r?\n/).pop() ?? 0);
    if (appPid > 0) await probe("raise", appPid).catch(() => {});
    return appPid;
}
const kill = () => g(`powershell -c "$p = Get-Process elur-windows -ErrorAction SilentlyContinue; ` +
    `$p | ForEach-Object { $_.CloseMainWindow() | Out-Null }; ` +
    `for ($i = 0; $i -lt 20 -and (Get-Process elur-windows -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 400 }; ` +
    `Get-Process elur-windows -ErrorAction SilentlyContinue | Stop-Process -Force"`, 30);
const memKb = async (pid) => {
    const out = await g(`powershell -c "(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).WorkingSet64"`, 30);
    return Math.round(+(out.trim() || 0) / 1024);
};

const nodes = async () => {
    for (let i = 0; i < 3; i++) {
        const t = await probeOk("dump", appPid);
        if (t) return Array.isArray(t) ? t : [t];
    }
    return await probe("dump", appPid).then(t => Array.isArray(t) ? t : [t]);
};
const byName = (ns, n) => ns.find(x => x.name === n);
const byText = (ns, t) => ns.find(x => (x.text ?? "") === t || (x.name ?? "") === t);
const center = (n) => [Math.floor((n.x ?? 0) + (n.w ?? 0) / 2), Math.floor((n.y ?? 0) + (n.h ?? 0) / 2)];

const shotPx = async (x, y) => (await probe("px", x, y)).rgb;
const isGreen = (c) => c && c[1] > 100 && c[1] - c[0] > 40 && c[1] - c[2] > 20;
const isRed = (c) => c && c[0] > 160 && c[0] - c[1] > 60 && c[0] - c[2] > 60;
const isBlue = (c) => c && c[2] > 120 && c[2] - c[0] > 50 && c[2] - c[1] > 30;

try {
    // --- sanidad del transporte ---
    const ping = await g("echo PONG", 30);
    if (!/PONG/.test(ping))
        throw new Error(`agente guest sin respuesta (${ping.trim().slice(0, 80)}) — ` +
            `levanta cli/vm-job-server.py y el agente (iex(irm ${JOBS}/agent/${VM}))`);

    if (!skipBuild) {
        console.log("[tck-win] gen-bundle platform-entry → generated/elurPlatform.js");
        execSync("bun cli/gen-bundle.mjs tests/tck/platform-entry.ts generated/elurPlatform.js --platform windows", { stdio: "inherit" });
        execSync("bun cli/gen-bundle.mjs tests/tck/lifecycle-entry.ts generated/elurLifecycle.js --platform windows", { stdio: "inherit" });
        execSync("bun cli/gen-bundle.mjs tests/tck/events-entry.ts generated/elurEvents.js --platform windows", { stdio: "inherit" });
    }

    // --- sync probe + bundles + asset al guest ---
    await g(`powershell -c "New-Item -ItemType Directory -Force '${WDIR}\\generated' | Out-Null"`, 30);
    await syncFile("cli/tck-windows-uia.ps1", PROBE_PS1);
    for (const b of ["elurPlatform.js", "elurLifecycle.js", "elurEvents.js"])
        await syncFile(`generated/${b}`, `${WDIR}\\generated\\${b}`);
    await g(`powershell -c "[IO.File]::WriteAllBytes('${WDIR}\\tck_pixel.png',[Convert]::FromBase64String('${assetB64}'))"`, 30);
    console.log("[tck-win] probe + bundles + asset sincronizados");

    // ---- TCK-BOOT ----
    const pid = await launch();
    check("TCK-BOOT", pid > 0, `pid=${pid}`);
    let tree = null;
    for (let i = 0; i < 60 && !(tree && tree.length > 4); i++) {
        await sleep(500);
        const t = await probeOk("dump", appPid);
        if (t && (!tree || (Array.isArray(t) ? t : [t]).length > tree.length))
            tree = Array.isArray(t) ? t : [t];
    }
    const win = tree?.find(n => n.role === "Window");
    check("TCK-WIN", !!win?.w, win ? `${win.w}x${win.h}` : "sin ventana");
    check("TCK-BOOT", !!tree && tree.length > 4, `nodos UIA=${tree?.length ?? 0}`);

    await sleep(2500);
    tree = await nodes();

    // ---- TCK-A11Y ----
    const want = ["tck:img-remote", "tck:input"];
    const missing = want.filter(n => !byName(tree, n));
    if (!byText(tree, "TCK plataforma")) missing.push("text:TCK plataforma");
    check("TCK-A11Y", missing.length === 0,
        missing.length ? `faltan: ${missing}` : "labels→Name + text→name propio");
    const heading = tree.find(n => (n.lct ?? "").toLowerCase().includes("head") && (n.name ?? "") === "TCK plataforma");
    if (heading) check("TCK-A11Y-AS", true, `lct='${heading.lct}'`);
    else note("TCK-A11Y-AS", "as=h1 sin LocalizedControlType 'heading' en UIA — gap declarado");
    check("TCK-A11Y-HIDDEN", !byName(tree, "tck:lane-a11y-hidden"),
        "accessible=false fuera de ControlView");

    // ---- TCK-IMG (pixel al centro del BoundingRectangle) ----
    // Una imagen sin bitmap aún no tiene rect UIA (carga async) — hay
    // que esperar a que remota/asset materialicen; error puede quedar
    // sin rect para siempre (su check es "no coloreado").
    await probeOk("raise", appPid);
    const shots = {};
    for (let i = 0; i < 20 && ["remote", "data", "asset"].some(l => !shots[l]); i++) {
        await sleep(600);
        const t = await probeOk("dump", appPid);
        const ns = t ? (Array.isArray(t) ? t : [t]) : [];
        for (const lane of ["remote", "slow", "error", "data", "asset"]) {
            const n = byName(ns, `tck:img-${lane}`);
            if (n?.w && !shots[lane]) shots[lane] = center(n);
        }
    }
    const px = async (lane) => shots[lane] ? shotPx(...shots[lane]) : null;
    check("TCK-IMG-REMOTE", isGreen(await px("remote")),
        shots.remote ? "" : "nodo sin rect tras espera");
    check("TCK-IMG-DATA", isRed(await px("data")),
        shots.data ? "" : "nodo sin rect tras espera");
    check("TCK-IMG-ASSET", isBlue(await px("asset")),
        shots.asset ? "" : "nodo sin rect tras espera");
    const errPx = await px("error");
    check("TCK-IMG-ERROR",
        !isGreen(errPx) && !isBlue(errPx) && !isRed(errPx),
        JSON.stringify(errPx));
    check("TCK-IMG-SLOW-PENDING", !isGreen(await px("slow")), "");

    await fetch(`http://localhost:${PORT}/release`).catch(() => { });
    let slowGreen = false;
    for (let i = 0; i < 15 && !slowGreen; i++) {
        await sleep(800);
        slowGreen = isGreen(await px("slow"));
    }
    check("TCK-IMG-SLOW", slowGreen, "");

    // ---- TCK-RTL: orden de rects (dir prop → Yoga direction) ----
    const ltrA = byName(tree, "tck:ltr-a"), ltrB = byName(tree, "tck:ltr-b");
    const rtlA = byName(tree, "tck:rtl-a"), rtlB = byName(tree, "tck:rtl-b");
    check("TCK-RTL",
        !!ltrA && !!ltrB && !!rtlA && !!rtlB &&
        ltrA.x < ltrB.x && rtlA.x > rtlB.x,
        `ltr ${ltrA?.x}<${ltrB?.x} · rtl ${rtlA?.x}>${rtlB?.x}`);

    // ---- TCK-FONT ----
    check("TCK-FONT", !!(byText(tree, "serif Aa") && byText(tree, "mono Aa")),
        "serif+mono presentes");

    // ---- TCK-I18N: el `label` pisa el Name del wrapper; el valor
    // renderizado vive en el hijo Text sin etiquetar. Medido: 'en-US',
    // '1,234,567.891', '2 items' — el módulo i18n sí está registrado.
    check("TCK-I18N",
        !!byText(tree, "en-US") && !!byText(tree, "1,234,567.891"),
        "locale+num renderizados");

    // ---- TCK-IME: foco + SendKeys → ValuePattern ----
    const input = byName(tree, "tck:input");
    if (input) {
        await probe("focus", appPid, "tck:input");
        await sleep(300);
        await probe("type", appPid, "tck:input", "tckhola");
        await sleep(800);
        const after = await nodes();
        // El texto vive en el Edit interno (ValuePattern) — el wrapper
        // Custom no lo expone. El label nombra a los dos; tomamos el
        // nodo con value real.
        const typed = after.find(n => n.name === "tck:input" &&
            typeof n.value === "string")?.value ?? "";
        check("TCK-IME", /tckhola/.test(typed), `value=${JSON.stringify(typed)}`);
    } else check("TCK-IME", false, "tck:input no encontrado");

    // ---- TCK-SCROLL: wheel → filas nuevas en el árbol ----
    const memBefore = await memKb(appPid);
    const filaNum = (n) => +((n.text ?? n.name ?? "").match(/^fila (\d+)/)?.[1] ?? -1);
    const maxPre = Math.max(...tree.map(filaNum));
    // El wheel debe caer sobre un nodo CON rect: las filas
    // virtualizadas sin rect no reciben entrada. Preferimos la última
    // fila materializada (borde del viewport) y como fallback el
    // contenedor grande con rect.
    const filaConRect = tree.filter(n => filaNum(n) >= 0 && n.w)
        .sort((a, b) => (a.y + a.h) - (b.y + b.h))
        .pop();
    const scrollN = filaConRect ??
        tree.filter(n => n.w > 100 && n.h > 100 && n.role !== "Window")
            .sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (scrollN?.w) {
        const [cx, cy] = center(scrollN);
        await probe("wheel", cx, cy, -8);
    }
    await sleep(1500);
    const treeAfter = await nodes();
    const maxNow = Math.max(...treeAfter.map(filaNum));
    check("TCK-SCROLL", !!scrollN && maxNow > maxPre, `max fila ${maxPre}→${maxNow}`);
    const memAfter = await memKb(appPid);
    check("TCK-MEM", memAfter > 0 && memAfter - memBefore < 150 * 1024,
        `WorkingSet ${memBefore}→${memAfter}KB delta<150MB`);

    // ---- TCK-GEOM: MoveWindow → redimensiona ----
    const before = tree.find(n => n.role === "Window");
    if (before?.w) {
        await probe("resize", appPid, 560, 980);
        await sleep(1500);
        const after = (await nodes()).find(n => n.role === "Window");
        check("TCK-GEOM", !!after && Math.abs((after.w ?? 0) - 560) <= 40,
            `w ${before.w}→${after?.w}`);
    } else check("TCK-GEOM", false, "ventana no encontrada");

    // ---- TCK-LIFECYCLE: kill + relaunch ----
    await kill();
    await sleep(800);
    const pid2 = await launch();
    let back = null;
    for (let i = 0; i < 40 && !back; i++) {
        await sleep(500);
        back = await probeOk("dump", appPid);
    }
    check("TCK-LIFECYCLE", pid2 > 0 && !!back, `re-init tras kill (pid=${pid2})`);

    // ---- TCK-STATE: NavState persistente → stack restaura ----
    await g(`powershell -c "Remove-Item -Force '%LOCALAPPDATA%\\elur\\elurLifecycle\\navstate.json' -ErrorAction SilentlyContinue"`, 30);
    await kill();
    await launch("elurLifecycle.js", "ElurLifecycle");
    await sleep(4000);
    let lc = await probeOk("dump", appPid);
    lc = Array.isArray(lc) ? lc : (lc ? [lc] : null);
    const btn = lc?.find(n => n.name === "detalle →");
    let restored = false;
    if (btn?.w) {
        await probe("click", ...center(btn));
        await sleep(1500);
        await kill();
        await sleep(800);
        await launch("elurLifecycle.js", "ElurLifecycle");
        await sleep(4000);
        lc = await probeOk("dump", appPid);
        lc = Array.isArray(lc) ? lc : (lc ? [lc] : null);
        restored = !!lc?.find(n => n.name === "lifecycle-detail") &&
            !!lc?.find(n => n.name === "estado:saved-session");
    }
    check("TCK-STATE", !!btn && restored,
        btn ? (restored ? "stack + app-state restaurados" : "relaunch cayó a home") : "botón detalle no encontrado");
    await g(`powershell -c "Remove-Item -Force '%LOCALAPPDATA%\\elur\\elurLifecycle\\navstate.json' -ErrorAction SilentlyContinue"`, 30);

    // ---- TCK-EV-*: gestos y teclado con entrada real ----
    await kill();
    await launch("elurEvents.js", "Elur TCK Eventos");
    let ev = null;
    for (let i = 0; i < 40 && !ev?.find?.(n => n.name === "tck:lp-box"); i++) {
        await sleep(500);
        const t = await probeOk("dump", appPid);
        ev = t ? (Array.isArray(t) ? t : [t]) : null;
    }
    const evText = async (prefix) => {
        const ns = await nodes();
        return (ns.find(n => (n.text ?? "").startsWith(prefix))?.text ??
            ns.find(n => (n.name ?? "").startsWith(prefix))?.name ?? "");
    };
    const evCenter = (name) => {
        const n = ev?.find(x => x.name === name);
        return n?.w ? center(n) : null;
    };

    const lp = evCenter("tck:lp-box");
    if (lp) {
        await probe("longpress", lp[0], lp[1], 1100);
        await sleep(600);
        const lpTxt = await evText("lp:"), prTxt = await evText("press:");
        check("TCK-EV-LONGPRESS", /^lp:\d+,\d+$/.test(lpTxt) && prTxt === "press:0",
            `${lpTxt} · ${prTxt} (el long-press no es press)`);
        await probe("click", lp[0], lp[1]);
        await sleep(600);
        check("TCK-EV-PRESS-AFTER-LP", (await evText("press:")) === "press:1",
            `${await evText("press:")} (un tap normal vuelve a ser press)`);
    } else check("TCK-EV-LONGPRESS", false, "tck:lp-box no encontrado");

    const pan = evCenter("tck:pan-box");
    if (pan) {
        await probe("drag", pan[0], pan[1], pan[0] + 120, pan[1], 14);
        await sleep(900);
        const panTxt = await evText("pan:");
        // mouse_event inyectado no produce ManipulationDelta en WinUI3 —
        // el gap está documentado (ADR-0220): el wiring vive en gestureEl.
        if (/^pan:start>/.test(panTxt))
            check("TCK-EV-PAN", true, panTxt);
        else {
            check("TCK-EV-PAN", false, panTxt || "pan:none");
            note("TCK-EV-PAN", "input inyectado no produce ManipulationDelta (ADR-0220) — pendiente hardware real");
        }
    } else note("TCK-EV-PAN", "tck:pan-box no encontrado");

    const submitInput = ev?.find(n => n.name === "tck:submit-input");
    if (submitInput) {
        await probe("type", appPid, "tck:submit-input", "hola");
        await probe("keys", "{ENTER}");
        await sleep(800);
        check("TCK-EV-SUBMIT", /^submit:hola/.test(await evText("submit:")),
            await evText("submit:"));
    } else note("TCK-EV-SUBMIT", "tck:submit-input no encontrado");

    // shortcut Mod+K → ctrl+k: requiere un control XAML con foco —
    // el click previo en submit-input lo deja, pero los combos safe en
    // edición sí disparan (ctrl+… pasa el guard).
    await probe("keys", "^k");
    await sleep(800);
    check("TCK-EV-SHORTCUT", /^sc:(ctrl\+k|k)/.test(await evText("sc:")),
        await evText("sc:"));

    const keyBox = evCenter("tck:key-box");
    if (keyBox) {
        await probe("click", keyBox[0], keyBox[1]);
        await probe("keys", "x");
        await sleep(600);
        check("TCK-EV-KEY", /^key:x/.test(await evText("key:")),
            await evText("key:"));
    } else note("TCK-EV-KEY", "tck:key-box no encontrado");

} catch (e) {
    failed++;
    report.push(`[tck-win] ERROR ${e.message}`);
    console.error("[tck-win] ERROR", e);
} finally {
    await kill().catch(() => { });
    writeFileSync(join(outDir, "report.txt"), report.join("\n") + "\n");
    console.log(`[tck-win] ${passed} passed, ${failed} failed → ${outDir}/report.txt`);
}
process.exit(failed ? 1 : 0);
