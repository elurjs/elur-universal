// @elurjs/i18n — negociación con el módulo nativo "i18n"
// (U20/ADR-0074, contrato de módulos ADR-0076). El host conoce dos
// datos que JS no puede derivar: la preferencia de locale del sistema
// y el offset de zona horaria. Viajan por el comando "info" →
// {locales: string[], tzOffsetMinutes: number}.
//
// La app declara el módulo en `services.modules.optional:
// [i18nModuleDef]` y pasa la entrada negociada (`handle.modules.i18n`)
// a createI18n — el paquete es dueño de la negociación, el framework
// solo transporta el canal. `elur.plugin.json` verifica el binding
// host (android//linux/ en el paquete) contra este def — ADR-0077.
//
// El formateo NO viaja por el módulo: es JS puro (createI18n) — una
// invocación async por string rompería el render síncrono y abriría
// divergencia por versión de ICU del host. El módulo es una capacidad
// OPCIONAL: sin él el fallback es {locales:["en-US"], tzOffset:0} —
// formato siempre disponible, negociación degradada y visible.

// Pre-publish: el contrato de módulos es co-versionado con el
// framework en este repo — al publicar, pasa a dep de @elurjs/universal.
import type { ModuleEntry, ModuleHandle, NativeModuleDef } from "../../../src/native/module";
import { NATIVE_ABI_VERSION } from "../../../src/native/module";
import type { I18nHostInfo } from "./index";

export const I18N_MODULE = "i18n";

/** Manifiesto del módulo host: un comando, sin permisos ni eventos. */
export const i18nModuleDef: NativeModuleDef = {
    name: I18N_MODULE,
    abiVersion: NATIVE_ABI_VERSION,
    version: "1.0.0",
    capabilities: ["i18n-host-info"],
    // Android/Linux vía binding nativo (android//linux/ en el paquete); web vía
    // la variante JS src/web.ts (ADR-0082) — auto-registrada al
    // importar "@elurjs/i18n/web".
    platforms: ["android", "web", "linux"],
    fallback: { web: "./src/web.ts" },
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

function isHandle(m: ModuleEntry | ModuleHandle): m is ModuleHandle {
    return typeof (m as ModuleHandle).invoke === "function";
}

/**
 * Consulta la info al host por la entrada negociada (ADR-0076):
 * sentinel `unavailable`, ausencia o rechazo del invoke →
 * I18N_FALLBACK — la app formatea siempre; la negociación cae al
 * fallbackLocale en vez de dejar la app sin texto.
 */
export async function queryHostInfo(
    entry: ModuleEntry | ModuleHandle | null | undefined,
): Promise<I18nHostInfo> {
    if (!entry || !isHandle(entry)) return I18N_FALLBACK;
    try {
        const info = (await entry.invoke("info")) as Partial<I18nHostInfo>;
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
