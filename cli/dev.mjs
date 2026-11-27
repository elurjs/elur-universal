#!/usr/bin/env node
// cli/dev.mjs — loop de desarrollo (T-8): watch → rebuild → relaunch.
//
//   elur dev --target android [--app entry.ts] [--engine X]
//   elur dev --target web [--app entry.ts]
//   elur dev --target web --ssr --app <appDir> [--port 3418]
//        [--config cfg] [--shells m] [--scheme-cookie n] [--out dir]
//   --full   fuerza rebuild APK + adb install (Kotlin/manifest/plugins)
//   --no-serve  no levanta el servidor estático web con auto-reload
//   --json   logs estructurados NDJSON por stdout (ADR-0106): una línea
//            {"ts":ms,"ev":"dev.build.end",...} por evento; la salida de
//            los subprocesos se desvía a stderr para no romper el stream.
//
// Android por defecto NO reinstala: el host lee appAsset custom desde
// /data/local/tmp primero (dev path U13) — el loop es rebuild JS +
// adb push + am start (sin gradle, sin install). Web solo rebuja dist/
// — el refresh del navegador es del usuario.

import { execFileSync, spawn } from "node:child_process";
import { createServer as httpCreateServer } from "node:http";
import { createServer as netCreateServer } from "node:net";
import {
    createReadStream, existsSync, readdirSync, readFileSync, statSync, watch,
} from "node:fs";
import { resolve, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
    findLinuxHostBin as resolveLinuxHostBin,
    findLinuxHostSource,
    findWindowsHostBin as resolveWindowsHostBin,
    isPlatformInstalled,
} from "./lib-platforms.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
    console.log(
        "uso: elur dev [--target web|android|linux|windows] [--app src/entry.ts] " +
        "[--port 3419] [--strict-port] [--full] [--no-serve] [--dev-fast] [--json]",
    );
    process.exit(0);
}
const opt = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : undefined;
};

const target = opt("--target") ?? "android";
if ((target === "android" || target === "linux" || target === "windows") &&
    !isPlatformInstalled(target, process.cwd(), root)) {
    console.error(`[dev] plataforma '${target}' no instalada en este proyecto — ejecuta: npx elur add ${target}`);
    process.exit(1);
}
const appEntry = opt("--app") ??
    (existsSync(join(process.cwd(), "src/entry.ts"))
        ? "src/entry.ts" : "examples/entry.ts");
const engineExtra = opt("--engine");
const full = args.includes("--full");
const jsonLogs = args.includes("--json");
// ADR-0213 — loop caliente: el build omite HBC/QJSC y bundles de
// verificación; el host cae a source JS.
const devFast = args.includes("--dev-fast");
// ADR-0142: --ssr en web sirve el SSR real en dev — rebuild del bundle
// server+client y restart del proceso bun por cambio.
const ssr = target === "web" && args.includes("--ssr");
// Puerto fijo solo con --strict-port; si no, se avanza hasta uno libre.
const strictPort = args.includes("--strict-port");
const ssrPort = opt("--port") ?? "3418";
let ssrPortResolved = Number(ssrPort);
// ADR-0214 — servidor estático dev con SSE de reload (SPA). `--no-serve`
// conserva el comportamiento anterior (solo rebuild de dist/).
const noServe = args.includes("--no-serve");
const webPort = opt("--port") ?? "3419";
const webEncoder = new TextEncoder();
function pickFreePort(start, span = 20) {
    return new Promise((done) => {
        const probe = (p) => {
            if (p >= start + span) return done(null);
            const s = netCreateServer();
            s.once("error", () => probe(p + 1));
            s.listen(p, () => s.close(() => done(p)));
        };
        probe(start);
    });
}
let webServer = null;
const webClients = new Set();
let ssrProc = null;
let linuxProc = null;
const ssrOutDir = () =>
    opt("--out") ?? join(
        dirname(resolve(process.cwd(), appEntry)), "dist", "ssr");
function restartSsrServer() {
    ssrProc?.kill("SIGTERM");
    const serverJs = join(ssrOutDir(), "server.js");
    ssrProc = spawn(process.execPath, [serverJs], {
        cwd: process.cwd(),
        env: { ...process.env, PORT: String(ssrPortResolved) },
        stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
    });
    ssrProc.on("exit", () => { /* el restart del próximo rebuild cubre */ });
}
function findLinuxHostBin() {
    return resolveLinuxHostBin(process.cwd(), root);
}
function restartLinuxHost() {
    if (noServe) return false;
    const hasDisplay = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
    if (!hasDisplay) return false;
    const bin = findLinuxHostBin();
    if (!bin) return false;
    try { linuxProc?.kill("SIGTERM"); } catch { }
    const genDir = join(process.cwd(), "generated");
    const appName = !devFast && existsSync(join(genDir, "elurApp.linux.es5.qjsc"))
        ? "elurApp.linux.es5.qjsc"
        : existsSync(join(genDir, "elurApp.linux.js"))
            ? "elurApp.linux.js"
            : !devFast && existsSync(join(genDir, "elurApp.es5.qjsc"))
                ? "elurApp.es5.qjsc"
                : "elurApp.js";
    linuxProc = spawn(bin, ["--dir", genDir, "--app", appName], {
        cwd: process.cwd(),
        stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
    });
    linuxProc.on("exit", () => { /* el próximo rebuild relanza */ });
    return true;
}
// ADR-0220: en Windows nativo el loop es local (rebuild → relaunch de
// elur-windows.exe, igual que Linux). Desde Linux/macOS el host corre
// remoto (VM/otra máquina) alcanzado por SSH — ELUR_WIN_SSH=user@host
// [:port] habilita scp a ELUR_WIN_DIR + relanzado por la scheduled task
// ELUR_WIN_TASK (debe existir y ejecutar elur-windows.exe sin --shot).
let winProc = null;
function findWindowsHostBin() {
    return resolveWindowsHostBin(process.cwd(), root);
}
function winSshTarget() {
    const raw = process.env.ELUR_WIN_SSH;
    if (!raw) return null;
    const at = raw.lastIndexOf(":");
    if (at > 0 && /^\d+$/.test(raw.slice(at + 1))) {
        return { dest: raw.slice(0, at), port: raw.slice(at + 1) };
    }
    return { dest: raw, port: "22" };
}
function restartWindowsHost() {
    if (noServe) return false;
    const genDir = join(process.cwd(), "generated");
    const appName = !devFast && existsSync(join(genDir, "elurApp.windows.es5.qjsc"))
        ? "elurApp.windows.es5.qjsc"
        : existsSync(join(genDir, "elurApp.windows.js"))
            ? "elurApp.windows.js"
            : !devFast && existsSync(join(genDir, "elurApp.es5.qjsc"))
                ? "elurApp.es5.qjsc"
                : "elurApp.js";
    if (process.platform === "win32") {
        const bin = findWindowsHostBin();
        if (!bin) return false;
        try { winProc?.kill(); } catch { }
        winProc = spawn(bin, ["--dir", genDir, "--app", appName], {
            cwd: process.cwd(),
            stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
        });
        winProc.on("exit", () => { /* el próximo rebuild relanza */ });
        return "local";
    }
    const sshT = winSshTarget();
    if (!sshT) return false;
    const winDir = process.env.ELUR_WIN_DIR ?? "C:/elur/generated";
    const task = process.env.ELUR_WIN_TASK ?? "elur-app-dev";
    const scpArgs = ["-P", sshT.port];
    const remoteName = appName.endsWith(".qjsc") ? "elurApp.es5.qjsc" : "elurApp.js";
    try {
        run("scp", ...scpArgs, join(genDir, "elurSignals.js"),
            `${sshT.dest}:${winDir}/`);
        run("scp", ...scpArgs, join(genDir, appName),
            `${sshT.dest}:${winDir}/${remoteName}`);
        run("ssh", "-p", sshT.port, sshT.dest,
            `taskkill /f /im elur-windows.exe 2>nul & schtasks /run /tn ${task}`);
        return "ssh";
    } catch {
        return false;
    }
}
const killSsr = () => { try { ssrProc?.kill("SIGKILL"); } catch { } };
const killLinux = () => { try { linuxProc?.kill("SIGTERM"); } catch { } };
const killWin = () => { try { winProc?.kill(); } catch { } };
const stopWeb = () => {
    for (const c of webClients) c.close();
    webClients.clear();
    try { webServer?.close(); } catch { }
    webServer = null;
};
process.on("exit", () => { killSsr(); killLinux(); killWin(); stopWeb(); });
process.on("SIGINT", () => { killSsr(); killLinux(); killWin(); stopWeb(); process.exit(130); });
process.on("SIGTERM", () => { killSsr(); killLinux(); killWin(); stopWeb(); process.exit(143); });

const WEB_DIST = () => join(process.cwd(), "targets/web/dist");
const WEB_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
};
function withReloadScript(html) {
    const script = `<script>(()=>{const es=new EventSource("/__elur_dev");` +
        `es.onmessage=e=>{if(e.data==="reload")location.reload();};` +
        `addEventListener("beforeunload",()=>es.close());})();</script>`;
    return html.includes("</body>")
        ? html.replace("</body>", script + "</body>")
        : html + script;
}
function handleWebRequest(req, res) {
    const dist = WEB_DIST();
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/__elur_dev") {
        res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            "connection": "keep-alive",
        });
        const entry = {
            send(msg) {
                try { res.write(`data: ${msg}\n\n`); } catch { }
            },
            close() {
                try { res.end(); } catch { }
            },
        };
        webClients.add(entry);
        entry.send("connected");
        req.on("close", () => {
            webClients.delete(entry);
        });
        return;
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/favicon.ico" && !existsSync(join(dist, "favicon.ico"))) {
        res.writeHead(204);
        res.end();
        return;
    }
    if (pathname === "/" || pathname.endsWith("/")) {
        pathname += "index.html";
    }
    const targetFile = resolve(dist, "." + pathname);
    if (targetFile !== dist &&
        !targetFile.startsWith(dist + sep)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
    }
    const fallback = join(dist, "index.html");
    const file = existsSync(targetFile) && statSync(targetFile).isFile()
        ? targetFile
        : fallback;
    if (!existsSync(file)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
    }
    if (file.endsWith(".html")) {
        res.writeHead(200, { "content-type": WEB_MIME[".html"] });
        res.end(withReloadScript(readFileSync(file, "utf8")));
        return;
    }
    const ext = file.slice(file.lastIndexOf("."));
    res.writeHead(200, {
        "content-type": WEB_MIME[ext] ?? "application/octet-stream",
    });
    createReadStream(file).pipe(res);
}
let webPortResolved = Number(webPort);
async function startWebServer() {
    if (ssr || target !== "web" || noServe || webServer) return;
    const dist = WEB_DIST();
    if (!existsSync(dist)) return;
    const base = Number(webPort);
    const span = strictPort ? 1 : 20;
    const picked = await pickFreePort(base, span);
    if (picked == null) {
        log("dev.web", {
            ok: false,
            error: `EADDRINUSE ${base}..${base + span - 1}`,
            msg: `ningún puerto libre en ${base}..${base + span - 1} — sigue el rebuild`,
        });
        return;
    }
    const srv = httpCreateServer(handleWebRequest);
    try {
        await new Promise((okListen, failListen) => {
            srv.once("error", failListen);
            srv.listen(picked, () => okListen());
        });
        webServer = srv;
        webPortResolved = picked;
        log("dev.web", {
            url: `http://localhost:${webPortResolved}`,
            msg: `sirviendo dist/ con reload en :${webPortResolved}` +
                (webPortResolved !== base ? ` (:${base} ocupado)` : ""),
        });
    } catch (e) {
        log("dev.web", {
            ok: false, error: String(e?.message ?? e),
            msg: `falló listen en :${picked} — sigue el rebuild`,
        });
    }
}
function broadcastReload() {
    if (!webServer) return;
    for (const c of webClients) c.send("reload");
    if (webClients.size > 0) {
        log("dev.web.reload", {
            clients: webClients.size, msg: "reload enviado",
        });
    }
}

// Logging NDJSON (ADR-0106): --json emite un objeto por línea en stdout;
// los subprocesos van a stderr (fd 2) para que el stream quede limpio.
function log(ev, fields = {}) {
    if (jsonLogs) {
        process.stdout.write(JSON.stringify({ ts: Date.now(), ev, ...fields }) + "\n");
    } else {
        const msg = fields.msg ?? ev;
        const rest = Object.entries(fields)
            .filter(([k]) => k !== "msg")
            .map(([k, v]) => `${k}=${v}`).join(" ");
        console.log(`[dev] ${msg}${rest ? " " + rest : ""}`);
    }
}

// cwd = proyecto del invocador; root solo para recursos del paquete.
const run = (cmd, ...a) =>
    execFileSync(cmd, a.filter(Boolean), {
        cwd: process.cwd(),
        stdio: jsonLogs ? ["ignore", 2, 2] : "inherit",
    });
const tryRun = (cmd, ...a) => {
    try {
        return execFileSync(cmd, a, { stdio: ["ignore", "pipe", "ignore"] })
            .toString();
    } catch { return null; }
};

// ADR-0213 — file-based routes: regenera routes.gen.ts antes del build
// si el entry tiene app/ con páginas. Sin app/ (rutas manuales) no toca
// nada; el watcher ya cubre los ficheros nuevos.
const routesAppDir = appEntry.endsWith(".ts")
    ? join(dirname(resolve(appEntry)), "app")
    : undefined;
function hasPage(dir, depth = 0) {
    if (!dir || depth > 8 || !existsSync(dir)) return false;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
            if (hasPage(join(dir, e.name), depth + 1)) return true;
        } else if (e.name === "page.ts") return true;
    }
    return false;
}
function genRoutesIfNeeded() {
    if (!routesAppDir || !hasPage(routesAppDir)) return;
    try {
        run(process.execPath, join(__dirname, "elur.mjs"),
            "gen-routes", "--app", routesAppDir);
        log("dev.routes", {
            app: routesAppDir, msg: "routes.gen.ts regenerado"
        });
    } catch (e) {
        log("dev.routes", {
            ok: false, error: String(e?.message ?? e),
            msg: "gen-routes falló — se conserva routes.gen.ts anterior"
        });
    }
}

// applicationId + sufijo debug (.dev) — el componente de launch es
// <applicationId>.dev/<main class>. Lee elur.app.json o el template.
function debugAppId() {
    for (const p of [join(process.cwd(), "elur.app.json"),
    join(root, "elur.app.json")]) {
        if (existsSync(p)) {
            const cfg = JSON.parse(readFileSync(p, "utf8"));
            if (cfg.applicationId) return cfg.applicationId + ".dev";
        }
    }
    for (const p of [
        join(process.cwd(), "targets/android/app/build.gradle.kts"),
        join(root, "targets/android/app/build.gradle.kts")]) {
        try {
            const kts = readFileSync(p, "utf8");
            const m = kts.match(/applicationId = "([^"]+)"/);
            return m ? m[1] + ".dev" : null;
        } catch { }
    }
    return null;
}

function deviceOnline() {
    const out = tryRun("adb", "devices");
    return !!out && out.split("\n").some((l) => l.trim().endsWith("device"));
}

function deviceHasPackage(pkgId) {
    if (!pkgId) return false;
    const out = tryRun("adb", "shell", "pm", "path", pkgId);
    return !!out && out.includes("package:");
}

async function rebuild() {
    const t0 = Date.now();
    log("dev.build.start", { target, app: appEntry, msg: "rebuilding" });
    genRoutesIfNeeded();
    try {
        if (target === "web") {
            if (ssr) {
                // --app aquí es el directorio de rutas (app/), como
                // en build --ssr/--ssg. --config/--shells/--out pasan.
                const ssrArgs = ["build", "--target", "web", "--ssr",
                    "--app", appEntry];
                for (const f of ["--config", "--shells", "--out",
                    "--lang", "--title", "--scheme-cookie"]) {
                    const v = opt(f);
                    if (v) ssrArgs.push(f, v);
                }
                run(process.execPath, join(__dirname, "elur.mjs"), ...ssrArgs);
                restartSsrServer();
                log("dev.build.end", {
                    ok: true, ms: Date.now() - t0,
                    port: ssrPortResolved,
                    msg: `SSR rebuild + server reiniciado (:${ssrPortResolved})`
                });
                return;
            }
            run(process.execPath, join(__dirname, "elur.mjs"), "build", "--target", "web",
                "--app", appEntry);
            await startWebServer();
            broadcastReload();
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                port: webServer ? webPortResolved : null,
                msg: webServer
                    ? `dist/ actualizado + reload (:${webPortResolved})`
                    : "dist/ actualizado — refresca el navegador",
            });
            return;
        }
        if (target === "linux") {
            run(process.execPath, join(__dirname, "elur.mjs"), "build", "--target", "linux",
                "--app", appEntry,
                ...(devFast ? ["--dev-fast"] : []), "--skip-host");
            if (full) {
                const linuxSrc = findLinuxHostSource(process.cwd(), root);
                const linuxBuildDir = linuxSrc ? join(linuxSrc, "build") : null;
                if (linuxBuildDir && existsSync(linuxBuildDir)) {
                    run("cmake", "--build", linuxBuildDir, "-j4");
                }
            }
            const launched = restartLinuxHost();
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                launch: launched,
                msg: launched
                    ? "bundle Linux actualizado + ventana relanzada"
                    : "bundle Linux actualizado en generated/",
            });
            return;
        }
        if (target === "windows") {
            run(process.execPath, join(__dirname, "elur.mjs"), "build", "--target", "windows",
                "--app", appEntry,
                ...(devFast ? ["--dev-fast"] : []),
                ...(full ? [] : ["--skip-host"]));
            const launched = restartWindowsHost();
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                launch: launched,
                msg: launched === "local"
                    ? "bundle Windows + elur-windows.exe relanzado"
                    : launched === "ssh"
                        ? "bundle Windows copiado + app relanzada (SSH)"
                        : process.platform === "win32"
                            ? "bundle Windows en generated/ (host no encontrado — ejecuta 'npx elur add windows' para @elurjs/windows-x64 o 'elur build --target windows --compile-host')"
                            : "bundle Windows en generated/ (ELUR_WIN_SSH no definido)",
            });
            return;
        }
        if (full) {
            run(process.execPath, join(__dirname, "elur.mjs"), "build", "--target", "android",
                "--app", appEntry, "--apk",
                ...(engineExtra ? ["--engine", engineExtra] : []),
                ...(devFast ? ["--dev-fast"] : []));
            if (deviceOnline()) {
                const apk = join(process.cwd(),
                    "targets/android/app/build/outputs/apk/debug/app-debug.apk");
                tryRun("adb", "install", "-r", apk);
                const id = debugAppId();
                if (id) tryRun("adb", "shell", "am", "start", "-n",
                    `${id}/com.elur.universal.MainActivity`);
                log("dev.build.end", {
                    ok: true, ms: Date.now() - t0,
                    path: "apk", msg: "APK reinstalado + relanzado"
                });
            }
            return;
        }
        // Path caliente: rebuild JS → push a /data/local/tmp → relaunch con
        // -e appAsset — sin gradle ni install si el APK ya está en el device.
        // Primer arranque tras `elur add android` (APK ausente en el device):
        // compila e instala el APK automáticamente para no fallar en silencio.
        const id = debugAppId();
        const online = deviceOnline();
        const needsInitialApk = online && id && !deviceHasPackage(id);
        run(process.execPath, join(__dirname, "elur.mjs"), "build", "--target", "android",
            "--app", appEntry,
            ...(needsInitialApk ? ["--apk"] : []),
            ...(engineExtra ? ["--engine", engineExtra] : []),
            ...(devFast ? ["--dev-fast"] : []));
        if (!online) {
            log("dev.build.end", {
                ok: true, ms: Date.now() - t0,
                push: false,
                msg: "sin device — assets listos, nada que relanzar"
            });
            return;
        }
        if (needsInitialApk) {
            const apk = join(process.cwd(),
                "targets/android/app/build/outputs/apk/debug/app-debug.apk");
            tryRun("adb", "install", "-r", apk);
        }
        const devAsset = "elurApp.dev.js";
        const androidBundle = existsSync(join(process.cwd(), "generated/elurApp.android.js"))
            ? join(process.cwd(), "generated/elurApp.android.js")
            : join(process.cwd(), "generated/elurApp.js");
        tryRun("adb", "push", androidBundle, `/data/local/tmp/${devAsset}`);
        if (id) {
            // ADR-0111: devSeq único por rebuild — onNewIntent lo usa de
            // trigger de relaunch aunque asset/engine sean idénticos, y
            // el host siembra el snapshot vivo (nav+app) en la instancia
            // nueva → hot reload con estado preservado.
            tryRun("adb", "shell", "am", "start", "-n",
                `${id}/com.elur.universal.MainActivity`,
                "-e", "appAsset", devAsset,
                "-e", "devSeq", String(Date.now()),
                ...(engineExtra ? ["-e", "engine", engineExtra] : []));
        }
        log("dev.build.end", {
            ok: true, ms: Date.now() - t0,
            push: `/data/local/tmp/${devAsset}`, launch: id,
            msg: `bundle → /data/local/tmp/${devAsset} + relaunch`
        });
    } catch (e) {
        log("dev.build.end", {
            ok: false, ms: Date.now() - t0,
            error: String(e?.message ?? e), msg: "build falló"
        });
    }
}

// Watch: walk de dirs fuente + watcher por directorio (fs.watch
// recursive no es portable a Linux) — re-escaneo en cada evento para
// capturar directorios nuevos.
const SKIP = new Set(
    ["node_modules", "build", "dist", "generated", ".gradle", ".git", ".kotlin"]);
function watchDirs() {
    const dirs = [];
    const seeds = [
        join(root, "src"),
        join(root, "packages"),
        resolve(appEntry.startsWith("/")
            ? appEntry : join(process.cwd(), appEntry))
            .replace(/[/\\][^/\\]+$/, ""),
        join(process.cwd(), "src"),
    ];
    const seen = new Set();
    const walk = (d, depth) => {
        if (depth > 8 || seen.has(d) || !existsSync(d) ||
            !statSync(d).isDirectory()) return;
        seen.add(d);
        dirs.push(d);
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory() && !SKIP.has(e.name)) {
                walk(join(d, e.name), depth + 1);
            }
        }
    };
    for (const s of seeds) walk(s, 0);
    return dirs;
}

log("dev.start", {
    target, app: appEntry, full, fast: devFast, json: jsonLogs,
    msg: `target=${target} app=${appEntry}${full ? " (full)" : ""}` +
        `${devFast ? " (fast)" : ""}`
});
if (ssr && !strictPort) {
    const free = await pickFreePort(Number(ssrPort));
    if (free != null) ssrPortResolved = free;
}
await rebuild();

let timer = null;
const watchers = [];
function arm() {
    for (const w of watchers.splice(0)) w.close();
    for (const d of watchDirs()) {
        watchers.push(watch(d, { persistent: true }, (ev, name) => {
            if (!name || name.startsWith(".")) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                log("dev.change", {
                    file: `${relative(root, d)}${sep}${name}`,
                    msg: `cambio en ${relative(root, d)}${sep}${name}`
                });
                void rebuild().then(() => arm());
            }, 400);
        }));
    }
}
arm();
log("dev.watch", { dirs: watchers.length, msg: "watching — Ctrl+C para salir" });
