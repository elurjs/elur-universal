#!/usr/bin/env node
// elur inspect — overlay de inspección en dev (docs §3.16): cajas con
// el id del Display List sobre cada nodo + avisos strict.
//
//   bun cli/elur.mjs inspect --target web [--url http://localhost:3419/]
//       (3419 = dev SPA; para el servidor SSR pasa --url …:3418)
//       → imprime la URL con ?__inspect=1 (con --open la abre en Chrome)
//   bun cli/elur.mjs inspect --target android [--serial id] \
//       [--config examples/mareas/elur.app.json | --package <id.dev>] \
//       [--asset elurApp.js]
//       → relanza la activity con `-e inspect true -e trace true`

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const flag = (n) => args.includes(`--${n}`);

const target = opt("target", "web");
const url = opt("url", "http://localhost:3419/");
const serial = opt("serial", null);
// Mismo convenio que visual-parity: el dev host instala con
// <applicationId>.dev — --config evita lanzar el paquete de otra app.
const cfgPath = opt("config", null);
const cfgPkg = (() => {
    if (!cfgPath) return null;
    try {
        const id = JSON.parse(readFileSync(cfgPath, "utf8")).applicationId;
        return id ? `${id}.dev` : null;
    } catch { return null; }
})();
const pkg = opt("package", cfgPkg ?? "com.elur.mareas.dev");
const activity = opt("activity", "com.elur.universal.MainActivity");
const asset = opt("asset", "elurApp.js");

if (target === "web") {
    const u = url + (url.includes("?") ? "&" : "?") + "__inspect=1";
    if (flag("open")) {
        spawnSync("google-chrome", [u], { detached: true, stdio: "ignore" }).unref?.();
        console.log(`[inspect] ${u}`);
    } else {
        console.log(`[inspect] abre: ${u}`);
    }
    process.exit(0);
}

const adb = ["adb", ...(serial ? ["-s", serial] : [])];
const r = spawnSync(adb[0], [
    ...adb.slice(1), "shell", "am", "start",
    "-n", `${pkg}/${activity}`,
    "--es", "appAsset", asset,
    "--ez", "inspect", "true",
    "--ez", "trace", "true",
], { stdio: "inherit" });
process.exit(r.status ?? 1);
