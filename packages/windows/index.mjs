/**
 * @elurjs/windows — descriptor del paquete de plataforma Windows (ADR-0223).
 * Resuelve el binario prebuilt (`@elurjs/windows-x64`) o el proyecto MSBuild/WinUI 3.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);

/** Fuentes C++/WinRT + MSBuild del host (`host/`). */
export const hostSourceDir = join(pkgDir, "host");
export const vcxprojPath = join(hostSourceDir, "elur-windows.vcxproj");

/** Resuelve el ejecutable prebuilt `@elurjs/windows-x64` si está instalado. */
export function resolvePrebuiltBin() {
    try {
        const subPkg = req.resolve("@elurjs/windows-x64/package.json");
        const bin = join(dirname(subPkg), "bin/elur-windows.exe");
        if (existsSync(bin)) return bin;
    } catch {
        // Optional dependency no instalada (p.ej. en Linux/macOS o arm64).
    }
    return null;
}
