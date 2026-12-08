// Artefactos de host generados en build (ADR-0102/0103) — funciones
// puras DOM-free: el I/O de archivos vive en cli/gen-host-integration.mjs.
//
// mergeAndroidManifestPermissions — materializa los PermissionDecl de
//   los plugin.json del grafo como bloque gestionado en el
//   AndroidManifest de la app (los sourceSets de Gradle no mergean
//   manifests de paquete — eso es propio de AAR).
//
// generateAndroidModuleRegistrar — emite ElurModuleRegistrar.kt con
//   una llamada de registro por binding declarado (equivalente al
//   PackageList de RN / GeneratedPluginRegistrant de Flutter).

export type AndroidPermissionRef = {
    /** Identificador Android completo — "android.permission.CAMERA". */
    perm: string;
    /** Paquete que lo declara — "@elurjs/camera" (trazabilidad). */
    pkg: string;
};

export const PERMISSIONS_BLOCK_BEGIN =
    "<!-- BEGIN ELUR MODULE PERMISSIONS (generated — do not edit) -->";
export const PERMISSIONS_BLOCK_END =
    "<!-- END ELUR MODULE PERMISSIONS -->";

const USES_PERMISSION_RE =
    /<uses-permission\s+android:name="([^"]+)"/g;

/**
 * Fusiona permisos declarados por los paquetes en el manifest de la
 * app. El bloque gestionado se regenera entero: idempotente — rebuild
 * no duplica. Reglas:
 *  - El bloque reemplaza cualquier bloque gestionado previo.
 *  - Un permiso ya declarado manualmente FUERA del bloque no se
 *    duplica (la declaración manual gana — es del usuario).
 *  - Sin permisos y sin bloque previo → el xml vuelve intacto.
 *  - Sin permisos y con bloque previo → el bloque se elimina.
 *  - Orden: alfabético por nombre de permiso (determinista).
 */
export function mergeAndroidManifestPermissions(
    xml: string,
    perms: AndroidPermissionRef[],
): string {
    // Bloque gestionado previo — se retira antes de medir los
    // permisos manuales (los del bloque no cuentan como manuales).
    const blockRe = new RegExp(
        "\\n*[ \\t]*" + escapeRe(PERMISSIONS_BLOCK_BEGIN) +
        "[\\s\\S]*?" + escapeRe(PERMISSIONS_BLOCK_END),
    );
    const withoutBlock = xml.replace(blockRe, "");

    const manual = new Set<string>();
    for (const m of withoutBlock.matchAll(USES_PERMISSION_RE)) {
        manual.add(m[1]);
    }

    const wanted = new Map<string, string>(); // perm → pkg (dedupe)
    for (const { perm, pkg } of perms) {
        if (!wanted.has(perm)) wanted.set(perm, pkg);
    }
    const names = [...wanted.keys()]
        .filter((p) => !manual.has(p))
        .sort();

    // Insertar justo antes de <application conservando la indentación
    // de la línea — si no existe, al final del elemento <manifest>.
    const appIdx = withoutBlock.indexOf("<application");
    const closeIdx = withoutBlock.lastIndexOf("</manifest>");
    const anchor = appIdx >= 0 ? appIdx : closeIdx;
    if (anchor < 0) return withoutBlock; // manifest malformado — no tocar
    const lineStart = withoutBlock.lastIndexOf("\n", anchor) + 1;
    const ws = withoutBlock.slice(lineStart, anchor);
    // La indentación del anchor; si la línea no la tiene (manifest
    // compacto) el bloque toma la convención del proyecto (4 espacios).
    const indent = /^[ \t]+$/.test(ws) ? ws : "    ";
    if (!names.length) {
        // Sin permisos: sin bloque previo → xml intacto; con bloque
        // previo → ya retirado arriba.
        return withoutBlock;
    }
    const safeXmlComment = (s: string) => s.replace(/--/g, "- -").replace(/[<>]/g, "");
    const block =
        indent + PERMISSIONS_BLOCK_BEGIN + "\n" +
        names.map((p) =>
            `${indent}<uses-permission android:name="${p}" /> <!-- ${safeXmlComment(wanted.get(p) ?? "")} -->`)
            .join("\n") + "\n" +
        indent + PERMISSIONS_BLOCK_END + "\n\n";
    // Canonical: exactamente una línea en blanco antes del bloque —
    // la regeneración produce el mismo xml byte a byte.
    const head = withoutBlock.slice(0, lineStart).replace(/\s+$/, "");
    return head + "\n\n" + block + withoutBlock.slice(lineStart);
}

export type AndroidBindingRef = {
    /** FQN de la clase ElurModule — "com.elurjs.camera.ElurCameraModule". */
    className: string;
    /** ctor declarado en bindings.android.ctor — default ["activity"]. */
    ctor?: string[];
    /** Ruta del sourceSet Kotlin del paquete relativa al
     *  build.gradle.kts — "…/android/src/main/java". */
    srcDir?: string;
};

/**
 * Config declarativa de la app consumidora (`elur.app.json` — spec en
 * docs/propuestas/toolchain-y-distribucion.md §3). La emite
 * `elur create`; el build la consume vía gen-host-integration: cada
 * campo se materializa en su artefacto (applicationId/version* →
 * defaultConfig, name → strings.xml, scheme → deep-link del manifest,
 * engine → --engine por defecto en elur.mjs).
 */
export const ANDROID_LOGICAL_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
    location: ["android.permission.ACCESS_COARSE_LOCATION"],
    location_precise: [
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_COARSE_LOCATION",
    ],
    location_background: [
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_BACKGROUND_LOCATION",
    ],
    camera: ["android.permission.CAMERA"],
    microphone: ["android.permission.RECORD_AUDIO"],
    notifications: ["android.permission.POST_NOTIFICATIONS"],
    photos: [
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_EXTERNAL_STORAGE",
    ],
    contacts: ["android.permission.READ_CONTACTS"],
    calendar: ["android.permission.READ_CALENDAR"],
    bluetooth: [
        "android.permission.BLUETOOTH_CONNECT",
        "android.permission.BLUETOOTH_SCAN",
    ],
};

const ANDROID_PERMISSION_RE = /^android\.permission\.[A-Za-z0-9_]+$/;

/**
 * Traduce los permisos declarativos de `elur.app.json` (nombres lógicos estándar
 * como `"location"`, `"camera"`, `"microphone"`, o constantes completas
 * `"android.permission.*"`) a referencias `AndroidPermissionRef` para
 * `mergeAndroidManifestPermissions`.
 */
export function appPermissionsToAndroidRefs(
    perms?: readonly string[],
): AndroidPermissionRef[] {
    if (!Array.isArray(perms) || perms.length === 0) return [];
    const out: AndroidPermissionRef[] = [];
    const seen = new Set<string>();
    for (const raw of perms) {
        if (typeof raw !== "string") continue;
        const key = raw.trim();
        if (!key) continue;
        const mapped = ANDROID_LOGICAL_PERMISSIONS[key] ??
            (ANDROID_PERMISSION_RE.test(key) ? [key] : []);
        for (const p of mapped) {
            if (!ANDROID_PERMISSION_RE.test(p)) continue;
            if (!seen.has(p)) {
                seen.add(p);
                out.push({ perm: p, pkg: "elur.app.json" });
            }
        }
    }
    return out;
}

export type ElurAppConfig = {
    name?: string;
    applicationId?: string;
    bundleId?: string;
    scheme?: string;
    engine?: string;
    versionName?: string;
    versionCode?: number;
    icon?: string;
    signing?: unknown;
    /** Permisos declarativos del SO que requiere la app (nombres estándar como
     *  `"location"`, `"camera"`, `"microphone"` o `"android.permission.*"`).
     *  `gen-host-integration` los materializa en `AndroidManifest.xml`. */
    permissions?: string[];
    /** ADR-0135 — registro de fuentes: `src` es relativa al cwd de la
     *  app (donde vive elur.app.json). El build las copia a assets
     *  Android (`fonts/`) y las sirve bajo `/_elur/fonts/` en web. */
    fonts?: AppFontDecl[];
};

/** Una cara de fuente registrable (ADR-0135). `weight` es numérico CSS
 *  (100–900; un rango "100 900" describe una variable font). */
export type AppFontDecl = {
    family: string;
    src: string;
    weight?: number | string;
    style?: "normal" | "italic";
};

/** Manifiesto que el renderer Android carga de assets/fonts/fonts.json:
 *  familia → caras con su archivo en assets/fonts/. */
export function generateFontsManifest(
    fonts: AppFontDecl[],
): string {
    const map: Record<string, { file: string; weight?: number | string; style?: string }[]> = {};
    for (const f of fonts) {
        if (!f.family || !f.src) continue;
        const file = f.src.split("/").pop()!;
        (map[f.family] ??= []).push({
            file, weight: f.weight, style: f.style ?? "normal",
        });
    }
    return JSON.stringify({ fonts: map }, null, 2) + "\n";
}

/** `@font-face` por cara registrada — `font-display:swap` para que el
 *  SSR pinte con la fallback mientras carga. `hrefBase` es la URL pública
 *  (`/_elur/fonts` por convención del handler y del build). */
export function generateFontFaceCss(
    fonts: AppFontDecl[], hrefBase = "/_elur/fonts",
): string {
    return fonts.filter((f) => f.family && f.src).map((f) => {
        const file = f.src.split("/").pop()!;
        const w = f.weight ?? "normal";
        const style = f.style ?? "normal";
        return `@font-face{font-family:'${f.family}';src:url('${hrefBase}/${file}');font-weight:${w};font-style:${style};font-display:swap}`;
    }).join("");
}

/** Reemplaza un `key = value` dentro de un bloque `{ … }` localizado
 *  por un marcador. Solo toca la primera ocurrencia dentro del bloque —
 *  idempotente por construcción. */
function setKtsPropInBlock(
    src: string, blockMarker: string, key: string, value: string,
): string {
    const b = src.indexOf(blockMarker);
    if (b < 0) return src;
    const end = src.indexOf("\n    }", b);
    if (end < 0) return src;
    const seg = src.slice(b, end);
    const re = new RegExp("(\\n[ \\t]*" + escapeRe(key) + " = )[^\\n]+");
    const patched = seg.replace(re, "$1" + value);
    return src.slice(0, b) + patched + src.slice(end);
}

/**
 * Materializa la identidad de app en build.gradle.kts: applicationId,
 * versionCode y versionName de `defaultConfig { … }`. El namespace y
 * los sufijos de buildType (debug ".dev") no se tocan — son del
 * proyecto, no de la identidad publicable.
 */
export function applyAppConfigGradle(kts: string, cfg: ElurAppConfig): string {
    let out = kts;
    if (cfg.applicationId) {
        out = setKtsPropInBlock(
            out, "defaultConfig", "applicationId", `"${cfg.applicationId}"`);
    }
    if (typeof cfg.versionCode === "number") {
        out = setKtsPropInBlock(
            out, "defaultConfig", "versionCode", String(cfg.versionCode));
    }
    if (cfg.versionName) {
        out = setKtsPropInBlock(
            out, "defaultConfig", "versionName", `"${cfg.versionName}"`);
    }
    return out;
}

/** Materializa el nombre visible de la app en res/values/strings.xml. */
export function applyAppConfigStrings(xml: string, cfg: ElurAppConfig): string {
    if (!cfg.name) return xml;
    return xml.replace(
        /(<string\s+name="app_name">)[^<]*(<\/string>)/,
        `$1${cfg.name}$2`);
}

/**
 * Materializa el deep-link scheme en el manifest: el <data …> del
 * intent-filter BROWSABLE con android:host="app". Otros filtros (App
 * Links verificados del usuario, si los añadió) no se tocan.
 */
export function applyAppConfigManifestScheme(
    xml: string, cfg: ElurAppConfig,
): string {
    if (!cfg.scheme) return xml;
    return xml.replace(/<data\b[^>]*\/>/g, (tag) =>
        tag.includes('android:host="app"')
            ? tag.replace(
                /android:scheme="[^"]*"/, `android:scheme="${cfg.scheme}"`)
            : tag);
}

/**
 * Emite proguard-rules-elur.pro (T-6): keep rules para las clases que
 * el registrant instancia por FQN y para los entry points del host que
 * el engine alcanza por JNI desde C++ (jsBridge/registry/renderer —
 * sin keep, R8 los renombra y el bridge rompe en release minificado).
 */
export function generateProguardKeepRules(
    entries: AndroidBindingRef[],
): string {
    const sorted = entries.slice().sort((a, b) =>
        a.className.localeCompare(b.className));
    const lines = sorted.map((e) => `-keep class ${e.className} { *; }`);
    return `# Generated by cli/gen-host-integration.mjs — do not edit.
# ADR-0103/T-6: keep rules del shell + bindings de paquetes.
# El engine llama métodos Java por JNI (postToJs/callHandler/dispatch) —
# sin keep, R8 minificado renombra la superficie del bridge.
-keep class com.elur.universal.** { *; }
-keep class com.facebook.jni.** { *; }
-keep class com.facebook.soloader.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
# Bindings de paquetes (bindings.android.class de los plugin.json):
${lines.length ? lines.join("\n") : "# (ningún binding en el grafo)"}
`;
}

/** Expresión Kotlin del argumento según el ctor declarado:
 *  activity/context → `activity` (Activity is-a Context);
 *  application → `activity.application`. */
function ctorArgExpr(kind: string): string {
    return kind === "application" ? "activity.application" : "activity";
}

/**
 * Emite ElurModuleRegistrar.kt — objeto generado con una línea
 * `registerModule` por binding android del grafo, ordenado por FQN
 * (determinista). El host lo invoca una vez desde la composition root:
 * `ElurModuleRegistrar.registerAll(renderer, this)`.
 */
export function generateAndroidModuleRegistrar(
    entries: AndroidBindingRef[],
): string {
    const sorted = entries.slice().sort((a, b) =>
        a.className.localeCompare(b.className));
    const body = sorted.map((e) => {
        const ctor = e.ctor?.length ? e.ctor : ["activity"];
        const args = ctor.map(ctorArgExpr).join(", ");
        return `        renderer.registerModule(${e.className}(${args}))`;
    }).join("\n");
    return `// Generated by cli/gen-host-integration.mjs — do not edit.
package com.elur.universal

import android.app.Activity

/** Registrant de módulos de paquetes (ADR-0103): una entrada por
 *  bindings.android.class de los elur.plugin.json del grafo. */
object ElurModuleRegistrar {
    fun registerAll(renderer: ElurHostRenderer, activity: Activity) {
${body}
    }
}
`;
}

/** Binding nativo Linux declarado en `bindings.linux` del
 *  elur.plugin.json: `register` = función C++ que instala el módulo
 *  en el registry (`void f()`); `sources` = .cpp del binding
 *  relativos a la RAÍZ del repo (compilados por targets/linux). */
export type LinuxBindingRef = {
    register: string;
    sources: string[];
};

/**
 * Emite `generated/elur_module_registrar.cpp` + `module_sources.cmake`
 * para el host Linux (ADR-0103, port del registrar Android). El .cpp
 * define `registerGeneratedModules()` (símbolo fuerte sobre el weak
 * de elur_modules.cpp) con una llamada por binding, ordenada por
 * nombre (determinista). El .cmake lista las fuentes de bindings para
 * el target elur-linux.
 */
export function generateLinuxModuleArtifacts(
    entries: LinuxBindingRef[],
): { registrar: string; sources: string } {
    const sorted = entries.slice().sort((a, b) =>
        a.register.localeCompare(b.register));
    const decls = sorted.map((e) => `void ${e.register}();`).join("\n");
    const calls = sorted.map((e) => `    ${e.register}();`).join("\n");
    const registrar = `// Generated by cli/gen-host-integration.mjs — do not edit.
#include "elur_modules.h"

${decls}

namespace elur::modules {

/** Registrant de módulos de paquetes (ADR-0103 linux): una llamada por
 *  bindings.linux.register de los elur.plugin.json del grafo. */
void registerGeneratedModules() {
${calls || "    // sin bindings linux en el grafo"}
}

} // namespace elur::modules
`;
    const allSrc = sorted
        .flatMap((e) => e.sources)
        .sort()
        .map((s) => `    \${CMAKE_CURRENT_SOURCE_DIR}/../../${s}`)
        .join("\n");
    const sources = `# Generated by cli/gen-host-integration.mjs — do not edit.
# Fuentes de bindings.linux de los elur.plugin.json del grafo.
set(ELUR_MODULE_SOURCES
${allSrc}
)
`;
    return { registrar, sources };
}

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const SOURCES_BLOCK_BEGIN =
    "// BEGIN ELUR MODULE SOURCES (generated — do not edit)";
export const SOURCES_BLOCK_END = "// END ELUR MODULE SOURCES";

/**
 * Fusiona el bloque gestionado de `java.srcDir` de paquetes en
 * build.gradle.kts (sourceSets.main) — mismo mecanismo que el merge de
 * permisos: idempotente, determinista (orden por ruta), sin bloque si
 * no hay bindings. El bloque va al final de `named("main") { … }` —
 * antes de su llave de cierre.
 */
export function mergeGradleModuleSources(kts: string, srcDirs: string[]): string {
    const blockRe = new RegExp(
        "\\n*[ \\t]*" + escapeRe(SOURCES_BLOCK_BEGIN) +
        "[\\s\\S]*?" + escapeRe(SOURCES_BLOCK_END),
    );
    const withoutBlock = kts.replace(blockRe, "");
    // Las srcDir sueltas que apuntan a bindings de paquete
    // (…/android/src/main/java) pasan a ser gestionadas por el bloque;
    // las del host (jniLibs, tests/wire) no se tocan.
    const cleaned = withoutBlock.replace(
        /\n?[ \t]*java\.srcDir\("[^"]*\/android\/src\/main\/java"\)\n?/g, "\n")
        .replace(/\n{3,}/g, "\n\n");

    if (!srcDirs.length) return cleaned;

    const mainIdx = cleaned.indexOf('named("main")');
    if (mainIdx < 0) return cleaned;
    const closeIdx = cleaned.indexOf("\n        }", mainIdx);
    if (closeIdx < 0) return cleaned;

    const indent = "            ";
    const block = "\n" +
        indent + SOURCES_BLOCK_BEGIN + "\n" +
        srcDirs.slice().sort()
            .map((d) => `${indent}java.srcDir("${d}")`).join("\n") + "\n" +
        indent + SOURCES_BLOCK_END;
    return cleaned.slice(0, closeIdx) + block + cleaned.slice(closeIdx);
}
