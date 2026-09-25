// cli/hermes-pair.mjs — resolución del par compilador+runtime Hermes (U18/ADR-0072).
//
// La auditoría demostró que "Hermes 1.0.0 / HBC 99" no identifica un build:
// el bytecode del hermesc npm (hermes-compiler@260318099.0.2, el que compila
// el APK) rompe bajo el runtime del clon local (object rest vacío, async
// TypeError) — pares con la misma etiqueta no son intercambiables.
//
// Pares declarados:
//   clone      — ../hermes/build/bin/{hermesc,hermes}: MISMO build local,
//                consistente para la lane de escritorio.
//   npm+device — node_modules/hermes-compiler → hbc → hermes-android
//                on-device: el par de producción. En escritorio no hay
//                runtime npm (hermesc no tiene -exec) — se certifica por el
//                TCK de plataforma (tck-platform.mjs --engine hermes).
//   env        — HERMESC_BIN + HERMES_BIN ambos definidos: el usuario
//                declara el par; se registra y se ejecuta.
//
// PROHIBIDO: npm-hermesc + clone-hermes (mezcla probada rota). Si solo hay
// un binario del par, la lane no se habilita — nunca se reemplaza por otro.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const sha8 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);

/**
 * Resuelve el par declarado. Devuelve { pair, hermesc, hermes, note }
 * o null si ningún par consistente está disponible.
 */
export function resolveHermesPair(root) {
    const envC = process.env.HERMESC_BIN;
    const envR = process.env.HERMES_BIN;
    if (envC || envR) {
        if (!envC || !envR) return null; // par a medias — no se adivina el otro
        if (!existsSync(envC) || !existsSync(envR)) return null;
        return {
            pair: "env",
            hermesc: envC,
            hermes: envR,
            note: `env-override hermesc@${sha8(envC)} + hermes@${sha8(envR)}`,
        };
    }
    const cloneC = resolve(root, "../hermes/build/bin/hermesc");
    const cloneR = resolve(root, "../hermes/build/bin/hermes");
    if (existsSync(cloneC) && existsSync(cloneR)) {
        return {
            pair: "clone",
            hermesc: cloneC,
            hermes: cloneR,
            note: `clone hermesc@${sha8(cloneC)} + hermes@${sha8(cloneR)}`,
        };
    }
    return null;
}

/** El compilador que produce los .hbc del APK — el del par npm+device. */
export function productionCompiler(root) {
    const p = join(root, "node_modules/hermes-compiler/hermesc/linux64-bin/hermesc");
    return existsSync(p) ? { path: p, note: `npm hermesc@${sha8(p)}` } : null;
}
