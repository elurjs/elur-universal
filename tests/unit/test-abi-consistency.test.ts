// Consistencia de versiones de contrato entre las tres implementaciones del
// Display List: encoder TS (src/transport), decoder Kotlin y encoders C++
// (dlEncoder.h, compartido por JSI y QuickJS). Un drift aquí no lo detecta
// compilar — lo detecta este test leyendo las constantes de cada fuente.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DL_ABI_VERSION } from "../../src/transport/format";
import { IR_VERSION } from "../../src/ir/schema";

const ROOT = join(__dirname, "../..");

function constantFrom(file: string, name: string): number {
    const src = readFileSync(join(ROOT, file), "utf8");
    const m = src.match(new RegExp(`(?:const(?:expr)?\\s+(?:uint8_t\\s+|val\\s+)?|export const )${name}\\s*=\\s*(\\d+)`));
    if (!m) throw new Error(`${name} no encontrado en ${file}`);
    return Number(m[1]);
}

describe("consistencia de versiones de contrato", () => {
    it("DL_ABI_VERSION idéntica en TS, Kotlin y C++", () => {
        const kotlin = constantFrom("targets/android/app/src/main/java/com/elur/universal/ElurRenderer.kt", "DL_ABI_VERSION");
        const cpp = constantFrom("targets/android/app/src/main/cpp/dlEncoder.h", "DL_ABI_VERSION");
        expect({ ts: DL_ABI_VERSION, kotlin, cpp }).toEqual({
            ts: DL_ABI_VERSION, kotlin: DL_ABI_VERSION, cpp: DL_ABI_VERSION,
        });
    });

    it("IR_VERSION es un entero positivo", () => {
        expect(IR_VERSION).toBeGreaterThan(0);
    });
});
