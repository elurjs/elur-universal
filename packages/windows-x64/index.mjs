/**
 * @elurjs/windows-x64 — binario prebuilt `elur-windows.exe` + Bootstrap DLL (ADR-0223).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const binDir = join(dirname(fileURLToPath(import.meta.url)), "bin");
export const binPath = join(binDir, "elur-windows.exe");
