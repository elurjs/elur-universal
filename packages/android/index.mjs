/**
 * @elurjs/android — descriptor del paquete de plataforma Android (ADR-0223).
 * Expone la ruta de la plantilla Gradle/Kotlin/JNI para `elur add android`.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = dirname(fileURLToPath(import.meta.url));

/** Directorio de la plantilla Gradle empaquetada (`template/`). */
export const templateDir = join(pkgDir, "template");
