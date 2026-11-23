/**
 * @elurjs/linux-x64 — binario prebuilt `elur-linux` para Linux x64 (ADR-0223).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const binDir = join(dirname(fileURLToPath(import.meta.url)), "bin");
export const binPath = join(binDir, "elur-linux");
