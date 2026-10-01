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
    const block =
        indent + PERMISSIONS_BLOCK_BEGIN + "\n" +
        names.map((p) =>
            `${indent}<uses-permission android:name="${p}" /> <!-- ${wanted.get(p)} -->`)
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
    fun registerAll(renderer: ElurRenderer, activity: Activity) {
${body}
    }
}
`;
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
