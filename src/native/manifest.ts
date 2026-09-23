// Contrato de Módulos Nativos — §6.2 · CONTRATO CONGELADO v2
// Diseño validado en papel (Phase 0); implementación: Phase 1/2 cuando
// la app real necesite cámara/mapas. Cambios requieren ADR + bump ABI.
// v2: campo `sharedMemory` (regiones CESM declaradas por el módulo) —
// ADR-0055.

/** Versión del ABI host ↔ módulo. */
export const NATIVE_ABI_VERSION = 2;

/** Capability que habilita regiones de memoria compartida (CESM). */
export const SHARED_MEMORY_CAPABILITY = "elur.shared-memory";

/** Declaración de una región CESM en el manifiesto (§6.4.11, ADR-0055).
 *  `ring` está reservado — no implementado aún (creación lanza
 *  InvalidArgument en el core nativo). */
export type SharedRegionDecl = {
    mode?: "plain" | "ring";
    access?: "read" | "write" | "readWrite";
    byteLength: number;
    /** Solo regiones worklet-safe pueden proyectarse en mini-contextos
     *  del hilo UI (§6.4.14). */
    workletSafe?: boolean;
};

// Manifiesto del plugin (elur.plugin.json)

export type PluginManifest = {
    name: string;                                   // "elur.camera"
    abiVersion: number;                             // == NATIVE_ABI_VERSION
    version: string;                                // semver del plugin
    capabilities: string[];                         // "elur.camera", "elur.camera.preview"…
    permissions?: PermissionDecl[];
    targets: {
        android?: { package: string; minSdk?: number };
        ios?: { module: string; minVersion?: string };
        web?: { entry: string };                    // módulo JS/WASM
    };
};

export type PermissionDecl = {
    id: string;                                     // "camera"
    required: boolean;
    ios?: string;                                   // "NSCameraUsageDescription"
    android?: string;                               // "android.permission.CAMERA"
    web?: string;                                   // "mediaDevices"
};

// Definición del módulo (lado JS) — defineNativeModule()

export type CommandSpec = {
    input: Record<string, string>;                  // { quality: "number?", facing: "'front'|'back'?" }
    output: Record<string, string>;                 // { uri: "string", width: "number" }
};

export type NativeModuleDef = {
    name: string;
    abiVersion: number;
    version: string;
    capabilities: string[];
    permissions?: PermissionDecl[];

    /** Primitiva 1 — Commands: llamadas async request/response. */
    commands?: Record<string, CommandSpec>;

    /** Primitiva 2 — Host Objects: objetos nativos expuestos a JS (syscalls). */
    hostObjects?: Record<string, { methods: Record<string, CommandSpec> }>;

    /** Primitiva 3 — Platform Views: vistas nativas embebibles en el árbol. */
    platformViews?: Record<string, { props: Record<string, string> }>;

    /** Eventos: capacidad transversal, no cuarta primitiva (§6.2.2). */
    events?: string[];

    /** Regiones CESM que el módulo crea/comparte (ADR-0055). Exige
     *  `capabilities` con "elur.shared-memory". No es una primitiva de
     *  UI — es transporte runtime (§6.4). */
    sharedMemory?: Record<string, SharedRegionDecl>;
};

// defineNativeModule + createModuleRuntime (el runtime de comandos/
// eventos del SDK) viven en ./module — ADR-0051.
