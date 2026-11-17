// src/sdui/profile.ts — perfil declarado del cliente SDUI (ADR-0182
// §P1): vocabulario compartido por cliente y gateway. Vive aparte
// porque el cliente lo necesita sin arrastrar el pipeline del gateway
// (downlevel/lower) a su bundle.
//
// El perfil lo declara el runtime (`versions()`) — nunca se adivina en
// el servidor: una plataforma sin columna en la matriz produce
// perfil null + diagnóstico, no una plataforma inventada.

import type { CapabilityPlatform } from "../ir/schema";
import { diagnostic, type Diagnostic } from "./diagnostics";
import type { SduiManifest } from "./manifest";
import { canonicalJson } from "./sign";

/** Perfil declarado del cliente — lo que el handshake publica:
 *  `versions()` del host da `ir`/`platform`/`sdui`; `manifest` es el
 *  digest (`manifestDigest`) de la superficie de módulos negociada —
 *  `profileFromRuntime` lo construye. */
export type SduiProfile = {
    platform: CapabilityPlatform;
    ir: number;
    /** Versión del dialecto que el cliente baja por sí mismo — ausente
     *  = cliente IR plano (solo `mountEnvelope` del gateway). */
    sdui?: number;
    /** Digest de la superficie de comandos del cliente (FNV-1a hex8).
     *  Si difiere del manifiesto de autorización del gateway, los
     *  intents pueden resolver contra comandos distintos en runtime. */
    manifest?: string;
};

/** Digest estable del manifiesto — FNV-1a sobre `canonicalJson`
 *  (mismo canon que la firma, sign.ts). DOM-free; viaja en el
 *  handshake para que el gateway verifique que su superficie coincide
 *  con la del cliente. */
export function manifestDigest(manifest: SduiManifest): string {
    const s = canonicalJson(manifest);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
}

/** Construye el perfil de handshake desde el descriptor del runtime
 *  (`versions()`). `platform` fuera de CAPABILITY_PLATFORMS no tiene
 *  columna en la matriz — no hay perfil servible (null + diagnóstico),
 *  nunca una plataforma inventada. `opts.manifest` = superficie ya
 *  construida del cliente (`manifestFromDefs` sobre los defs
 *  negociados) → su digest viaja en el perfil. */
export function profileFromRuntime(
    v: { platform: string; ir: number; sdui?: number },
    opts?: { manifest?: SduiManifest },
): { profile: SduiProfile | null; diagnostics: Diagnostic[] } {
    const platform = v.platform as CapabilityPlatform;
    if (platform !== "web" && platform !== "android" &&
        platform !== "linux" && platform !== "windows") {
        return {
            profile: null,
            diagnostics: [diagnostic("sdui.profile.platform", "capability",
                "error",
                `plataforma "${v.platform}" sin columna en la matriz — ` +
                "no hay perfil servible",
                { actual: v.platform,
                    expected: "web|android|linux|windows" })],
        };
    }
    const profile: SduiProfile = { platform, ir: v.ir };
    if (v.sdui !== undefined) profile.sdui = v.sdui;
    if (opts?.manifest !== undefined) {
        profile.manifest = manifestDigest(opts.manifest);
    }
    return { profile, diagnostics: [] };
}
