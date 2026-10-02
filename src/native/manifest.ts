// Contrato de Módulos Nativos — §6.2 · CONTRATO CONGELADO v3
// Diseño validado en papel (Phase 0); implementación: Phase 1/2 cuando
// la app real necesite cámara/mapas. Cambios requieren ADR + bump ABI.
// v2: campo `sharedMemory` (regiones CESM declaradas por el módulo) —
// ADR-0055.
// v3: canal de control `__elur_module_ctl` (handshake/suscripciones),
// errores canónicos, `events` con clase, `platforms`, `threading`,
// `timeoutMs` — ADR-0076.
// v4: host objects por handles — `<obj>/create`, `<obj>/<método>` y
// `release` con `handleId` como commands ordinarios; `release-all`
// sobre MODULE_CTL y purge por época (spec §7, ADR-0079).
// v5: `sharedMemory` declara sus campos en type-strings del DSL
// (ADR-0092) y `permission.request` pasa a comando estándar de todo
// módulo con `permissions` (spec §10.2, ADR-0093).
// v6: `sharedMemory.mode:"ring"` implementado — buffer circular de
// bytes SPSC con write parcial fail-on-full (ADR-0105).
// v7: proyección CESM ampliada — `cas`, `waitVersion`/`notify`,
// `buffer()` ArrayBuffer crudo, `writeBytes`/`readBytes`,
// `writeString`/`readString`, `writeStruct`/`readStruct` sobre plain;
// `ringWait` sobre ring (ADR-0113).

/** Versión del ABI host ↔ módulo. */
export const NATIVE_ABI_VERSION = 7;

/** Capability que habilita regiones de memoria compartida (CESM). */
export const SHARED_MEMORY_CAPABILITY = "elur.shared-memory";

/** Módulo de control reservado (ADR-0076): handshake, subscribe y
 *  unsubscribe viajan como commands ordinarios sobre él — el registry
 *  del host lo atiende internamente, nunca despacha a módulos de
 *  usuario. Cero glue nuevo por motor. */
export const MODULE_CTL = "__elur_module_ctl";

/** Comando estándar de petición de permiso (spec §10.2, ABI v5): todo
 *  módulo con `permissions` lo responde — `{id}` → `{granted: bool}`.
 *  El host ejecuta el flujo de su plataforma; nunca se auto-dispara
 *  dentro de dispatch: la app decide cuándo llamarlo. */
export const PERMISSION_REQUEST = "permission.request";

/** Códigos de error canónicos host↔JS (v4.1 §6.2.5 + adiciones
 *  `module_not_found`/`session_reset` — modulos-nativos.md §10). */
export type ModuleErrorCode =
    | "permission_denied" | "unavailable" | "cancelled" | "timeout"
    | "unknown_command" | "module_not_found" | "internal" | "session_reset"
    | "shared_memory_unavailable" | "shared_memory_handle_invalid"
    | "shared_memory_access_denied";

/** Razones de `unavailable` — la app distingue causa (§10.1). */
export type UnavailableReason =
    "capability" | "permission" | "resource" | "handle_invalid";

/** Vocabulario canónico de nombres de plataforma (D-A): un nombre fuera
 *  de esta lista es error del def, no "plataforma desconocida". */
export const PLATFORM_NAMES = [
    "android", "ios", "windows", "macos", "linux", "web",
];

/** Declaración de una región CESM en el manifiesto (§6.4.11, ADR-0055)
 *  — en type-strings del DSL desde ABI v5 (ADR-0092), una sola notación
 *  en todo el def. Vocabulario de campos cerrado (fail-loud):
 *
 *    mode        unión literal ⊆ {'plain','ring'} — un literal único
 *                fija el modo ("'plain'"); 'ring' implementado desde
 *                ABI v6 (ADR-0105): buffer circular de bytes SPSC.
 *    access      unión literal ⊆ {'read','write','readWrite'}.
 *    byteLength  requerido, "number" — el tamaño concreto lo fija el
 *                host al crear la región (el decl es contrato, no
 *                instancia: CESM se crea host-side y JS adjunta por
 *                nombre).
 *    workletSafe "boolean"["?"] — solo regiones worklet-safe se
 *                proyectan en mini-contextos del hilo UI (§6.4.14).
 */
export type SharedRegionDecl = Record<string, string>;

// Manifiesto del plugin (elur.plugin.json — §6.2.7, ADR-0077)
// Artefacto GENERADO del def TS por `elur plugin manifest` — nunca
// fuente de autoría (D-A). `plugin sync` lo verifica contra el def y
// las clases host presentes por plataforma declarada.

export type PluginManifest = {
    name: string;                    // paquete — "@elurjs/camera"
    moduleName: string;              // nombre de módulo — == def.name
    abiVersion: number;              // == NATIVE_ABI_VERSION
    version: string;                 // semver del plugin
    /** Plataformas con binding host en el paquete — subconjunto de
     *  PLATFORM_NAMES (absorbe el `targets` de v2: los detalles por
     *  plataforma — minSdk, minVersion — viven en su carpeta/build, no
     *  en el manifest). La presencia de un nombre exige su carpeta —
     *  `plugin sync` lo verifica. */
    platforms: string[];
    capabilities: string[];          // "elur.camera", "elur.camera.preview"…
    /** ADR-0102: PermissionDecl COMPLETOS del def (no solo ids) — el
     *  build necesita los identificadores por plataforma para
     *  materializar <uses-permission> / keys de Info.plist sin abrir
     *  el TS. Normalizados por id, ordenados. */
    permissions?: PermissionDecl[];
    /** ADR-0103: binding host por plataforma — campo AUTORABLE del
     *  JSON (no deriva del def: el def es contrato JS, el binding es
     *  metadata de build del paquete). `plugin sync`/`manifest` lo
     *  preservan; `plugin check` valida forma + presencia cuando la
     *  plataforma está declarada. El build lo consume para el
     *  registrant generado. */
    bindings?: {
        android?: {
            /** FQN de la clase ElurModule — "com.elurjs.camera.ElurCameraModule". */
            class: string;
            /** Args del ctor permitidos: "activity" (default),
             *  "context", "application". */
            ctor?: string[];
        };
        ios?: {
            /** Nombre de la clase/struct Swift que implementa el módulo. */
            class: string;
            /** Framework/module Swift que la exporta (paquete SPM). */
            framework?: string;
        };
    };
    /** Claves espejan los campos del def — diff def↔manifest mecánico
     *  (v4.1 usaba "views"; se unifica a `platformViews`). `types` se
     *  añadió en ADR-0081 (structs nombrados del DSL). */
    exports: {
        commands: string[];
        hostObjects: string[];
        platformViews: string[];
        sharedMemory: string[];
        types: string[];
    };
    /** D-F: entrada JS de la variante web del módulo, si existe. */
    fallback?: { web?: string };
};

export type PermissionDecl = {
    id: string;                                     // "camera"
    required: boolean;
    ios?: string;                                   // "NSCameraUsageDescription"
    android?: string;                               // "android.permission.CAMERA"
    windows?: string;                               // deviceCapability: "webcam"
    macos?: string;                                 // "NSCameraUsageDescription"
    linux?: string;                                 // portal/permission propio
    web?: string;                                   // "mediaDevices"
};

// Definición del módulo (lado JS) — defineNativeModule()

export type CommandSpec = {
    input: Record<string, string>;                  // { quality: "number?", facing: "'front'|'back'?" }
    output: Record<string, string>;                 // { uri: "string", width: "number" }
    /** Cola declarada en el spec (ADR-0076 §12): default "main". El host
     *  implementa las colas según su plataforma. */
    threading?: "main" | "worker" | "any";
    /** Presupuesto de la llamada — el host rechaza con `timeout` si se
     *  excede. */
    timeoutMs?: number;
};

/** Clase de evento obligatoria (v4.1 §6.3.3, ADR-0076 §11.3):
 *  `discrete` = payload serializado en el envelope; `continuous` =
 *  marcador CESM coalesced, con fallback a payload coalesced. */
export type EventDecl = { class: "discrete" | "continuous" };

export type NativeModuleDef = {
    name: string;
    abiVersion: number;
    version: string;
    capabilities: string[];
    permissions?: PermissionDecl[];

    /** Subconjunto de PLATFORM_NAMES que el módulo soporta (D-A); la
     *  ausencia equivale a todas las conocidas — la negociación
     *  `unavailable` se deriva de este campo (§8). */
    platforms?: string[];

    /** Primitiva 1 — Commands: llamadas async request/response. */
    commands?: Record<string, CommandSpec>;

    /** Primitiva 2 — Host Objects: objetos nativos expuestos a JS (syscalls).
     *  `props` fija el estado inicial de la respuesta del create;
     *  `events` declara sus emisiones con clase (ADR-0076). */
    hostObjects?: Record<string, {
        methods: Record<string, CommandSpec>;
        props?: Record<string, string>;
        events?: Record<string, EventDecl>;
    }>;

    /** Primitiva 3 — Platform Views: vistas nativas embebibles en el árbol. */
    platformViews?: Record<string, {
        props: Record<string, string>;
        events?: Record<string, EventDecl>;
        fallbackWeb?: boolean;
    }>;

    /** Tipos nombrados del módulo (spec §6.2 "objetos anidados",
     *  ADR-0081): structs referenciables por nombre en cualquier
     *  type-string del def — `input: { p: "GeoPoint" }` proyecta a una
     *  clase/interface nombrada en el codegen. Un ident que NO aparece
     *  aquí es una referencia opaca (payload JSON sin estructura
     *  proyectada — p.ej. "StateSnapshot"). */
    types?: Record<string, Record<string, string>>;

    /** Eventos: capacidad transversal, no cuarta primitiva (§6.2.2).
     *  Cada evento declara su clase (ADR-0076) — antes `string[]` en v2. */
    events?: Record<string, EventDecl>;

    /** Regiones CESM que el módulo crea/comparte (ADR-0055). Exige
     *  `capabilities` con "elur.shared-memory". No es una primitiva de
     *  UI — es estado compartido entre contextos (§6.4). */
    sharedMemory?: Record<string, SharedRegionDecl>;

    /** Codec binario opt-in (ADR-0106): `region` nombra una entrada
     *  `sharedMemory` con mode "ring" — JS escribe args codificados
     *  ahí y lee results de `<region>/out`; el wire lleva solo el
     *  marcador `{$bin,len}`. `byteLength` (default 65536) fija la
     *  capacidad de ambos rings. Exige la capability
     *  "elur.binary-codec" y que el host anuncie "binaryCodec" en el
     *  handshake (si no, los calls caen a JSON — negociación, no
     *  requisito duro). */
    binaryCodec?: { region: string; byteLength?: number };

    /** Variantes por plataforma sin binding nativo (D-F, ADR-0082).
     *  `web` = entrada del paquete que auto-registra la impl JS
     *  (`registerWebModule`) al importarse — `plugin sync` verifica
     *  que el fichero existe. Requiere "web" en `platforms`. */
    fallback?: { web?: string };
};

// defineNativeModule + createModuleRuntime (el runtime de comandos/
// eventos del SDK) viven en ./module — ADR-0051.
