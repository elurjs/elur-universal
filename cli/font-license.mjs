// ADR-0173: una fuente declarada en elur.app.json / elur.plugin.json se
// redistribuye dentro de cada artefacto (assets Android, generated/fonts
// Linux, dist SSR/SSG) — su licencia exige viajar con los archivos.
// copyFontLicenses busca junto a cada `src` un fichero de licencia
// (LICENSE*, LICENCE*, COPYING*, OFL*) y lo copia al mismo destino.
import { existsSync, readdirSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const FONT_LICENSE = /^(licen[cs]e|copying|ofl)(\.|_|-|$)/i;

export function copyFontLicenses(srcAbsPaths, destDir) {
    const dirs = [...new Set(srcAbsPaths.map((p) => dirname(p)))];
    let copied = 0;
    for (const d of dirs) {
        if (!existsSync(d)) continue;
        for (const name of readdirSync(d)) {
            if (!FONT_LICENSE.test(name)) continue;
            mkdirSync(destDir, { recursive: true });
            copyFileSync(join(d, name), join(destDir, name));
            copied++;
        }
    }
    return copied;
}
