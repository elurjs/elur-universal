/**
 * @elurjs/linux — descriptor del paquete de plataforma Linux (ADR-0223).
 * Resuelve el binario prebuilt (`@elurjs/linux-x64`) o las fuentes CMake/GTK4.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);

/** Fuentes CMake/GTK4 del host (`host/`). */
export const hostSourceDir = join(pkgDir, "host");

/** Resuelve el binario prebuilt `@elurjs/linux-x64` si está instalado. */
export function resolvePrebuiltBin() {
    if (process.platform === "linux" && process.arch === "x64") {
        try {
            const subPkg = req.resolve("@elurjs/linux-x64/package.json");
            const bin = join(dirname(subPkg), "bin/elur-linux");
            if (existsSync(bin)) return bin;
        } catch {
            // Optional dependency no instalada o arquitectura distinta.
        }
    }
    return null;
}
