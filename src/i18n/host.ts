// src/i18n/host.ts — obtención de I18nHostInfo en hosts embebidos
// (U20/ADR-0074). El host conoce dos datos que JS no puede derivar:
// la preferencia de locale del sistema y el offset de zona horaria.
// Viajan por el módulo nativo "i18n" (ABI de módulos ADR-0043), comando
// "info" → {locales: string[], tzOffsetMinutes: number}.
//
// El formateo NO viaja por el módulo: es JS puro (createI18n) — una
// invocación async por string rompería el render síncrono y abriría
// divergencia por versión de ICU del host. El módulo es una capacidad
// OPCIONAL: sin él el fallback es {locales:["en-US"], tzOffset:0} —
// formato siempre disponible, negociación degradada y visible.

import type { ModuleRuntime, NativeModuleDef } from "../native/module";
import { NATIVE_ABI_VERSION } from "../native/module";
import type { I18nHostInfo } from "./index";

export const I18N_MODULE = "i18n";

/** Manifiesto del módulo host: un comando, sin permisos ni eventos. */
export const i18nModuleDef: NativeModuleDef = {
    name: I18N_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["i18n-host-info"],
    // Binding host solo existe en Android (ElurI18nModule) — declarado
    // explícito; otra plataforma se añade al implementar su módulo.
    platforms: ["android"],
    commands: {
        info: {
            input: {},
            output: { locales: "string[]", tzOffsetMinutes: "number" },
        },
    },
};

export const I18N_FALLBACK: I18nHostInfo = {
    locales: ["en-US"],
    tzOffsetMinutes: 0,
};

/**
 * Consulta la info al host. Rechazo (módulo no registrado o error del
 * host) → I18N_FALLBACK — la app formatea siempre; la negociación cae
 * al fallbackLocale en vez de dejar la app sin texto.
 */
export async function loadI18nHostInfo(
    modules: Pick<ModuleRuntime, "register" | "module">,
): Promise<I18nHostInfo> {
    try {
        const handle = modules.register(i18nModuleDef);
        const info = (await handle.invoke("info")) as Partial<I18nHostInfo>;
        return {
            locales: Array.isArray(info.locales) && info.locales.length
                ? info.locales.map(String)
                : I18N_FALLBACK.locales,
            tzOffsetMinutes: typeof info.tzOffsetMinutes === "number"
                ? info.tzOffsetMinutes
                : 0,
        };
    } catch {
        return I18N_FALLBACK;
    }
}
