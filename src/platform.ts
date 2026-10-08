// Platform — constante de plataforma resuelta en BUILD (ADR-0101).
// DOM-free.
//
// El bundler sustituye `__ELUR_PLATFORM__` por un literal de string
// (`--define __ELUR_PLATFORM__='"android"'`) antes de emitir: en el
// artefacto cada chequeo es una comparación de literales y el
// minificador elimina las ramas de otras plataformas — a diferencia de
// RN, donde Platform.OS viaja al runtime y las ramas ajenas se
// embarcan en el bundle.
//
// Fallback de runtime (sin define: tsc, vitest, node): se detecta el
// entorno por globals — `ElurBridge`/`ElurBridgeHermes` = host embebido
// (hoy solo existe el target android), `document` = navegador, si no
// `node`. El fallback existe para tests y dev; el bundle siempre lleva
// el define y la primera rama gana.

declare const __ELUR_PLATFORM__: PlatformName | undefined;

export type PlatformName =
    "android" | "ios" | "linux" | "windows" | "web" | "desktop" | "node";

/** Orden de sufijos de archivo por plataforma — espejo de
 *  cli/platform-plugin.ts (la fuente ejecutable es la del plugin;
 *  esta constante es documentación consumible desde el runtime). */
export const PLATFORM_FILE_ORDER: Record<string, string[]> = {
    android: ["android", "native"],
    ios: ["ios", "native"],
    linux: ["linux", "native"],
    windows: ["windows", "native"],
    desktop: ["desktop", "native"],
    web: ["web"],
    node: ["node"],
};

function detectPlatform(): PlatformName {
    if (typeof __ELUR_PLATFORM__ !== "undefined") return __ELUR_PLATFORM__;
    const g = globalThis as Record<string, unknown>;
    const bridge = g.ElurBridge as { platform?: string } | undefined;
    if (typeof bridge !== "undefined" ||
        typeof g.ElurBridgeHermes !== "undefined") {
        // El host puede declarar su plataforma (patrón `engine`,
        // ADR-0041); ausente, el fallback legacy es android.
        const p = bridge?.platform;
        return (p === "ios" || p === "linux" || p === "windows" ||
            p === "desktop" ? p : "android") as PlatformName;
    }
    if (typeof document !== "undefined") return "web";
    return "node";
}

export const Platform = {
    OS: detectPlatform(),

    /** `native` = target embebido (android/ios/linux/windows/desktop) —
     *  nunca web ni node. Útil para "código que solo corre bajo bridge". */
    get isNative(): boolean {
        return Platform.OS === "android" || Platform.OS === "ios" ||
            Platform.OS === "linux" || Platform.OS === "windows" ||
            Platform.OS === "desktop";
    },
    get isAndroid(): boolean { return Platform.OS === "android"; },
    get isIOS(): boolean { return Platform.OS === "ios"; },
    get isLinux(): boolean { return Platform.OS === "linux"; },
    get isWindows(): boolean { return Platform.OS === "windows"; },
    get isWeb(): boolean { return Platform.OS === "web"; },
    get isDesktop(): boolean { return Platform.OS === "desktop"; },

    /** Select por plataforma con default. Sin clave de la plataforma
     *  vigente y sin `default` devuelve undefined — el caller decide;
     *  select no es assert. En bundle, con el define activo, la rama
     *  ajena ni viaja en el artefacto. */
    select<T>(spec: {
        android?: T; ios?: T; linux?: T; windows?: T; web?: T;
        desktop?: T;
        /** Plataformas embebidas cualquiera — menor precedencia que la
         *  clave específica, mayor que `default`. */
        native?: T;
        default?: T;
    }): T | undefined {
        const os = Platform.OS;
        if (os === "android" || os === "ios" || os === "linux" ||
            os === "windows" || os === "web" || os === "desktop") {
            const hit = spec[os];
            if (hit !== undefined) return hit;
            if (spec.native !== undefined) return spec.native;
        }
        return spec.default;
    },
};
