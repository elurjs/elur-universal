/**
 * @elurjs/universal — Elur Universal
 *
 * Superficie pública del framework. Un IR, un reconciler, backends puros.
 *
 * Capas (ver documento maestro v4.1):
 *   Capa 0  ./ir            IR universal + builder ui``
 *   Capa 3  ./reconciler    IR + signals → display list ops (DOM-free)
 *           ./transport     display list binario / JSON debug
 *   Capa 4  ./backends      aplicadores por plataforma (lado JS):
 *           ./backends/web      → mutaciones DOM
 *           ./backends/native  → marshaling a ElurBridge (host nativo)
 *   Capa 5  ./layout        Yoga (Phase 1)
 *   Capa 6  ./animations    worklets + runners (ADR-0025)
 *   §6.2    ./native        defineNativeModule + plugin manifest
 *   §12     ./router        router universal (core + adapters)
 *           ./hydration     marcadores data-elur + hydrate()
 *
 * Regla: `src/` = código que corre DENTRO del motor JS (V8/QJS/Hermes).
 * `targets/` = código del host (Kotlin/Gradle/html shell + entry).
 */
// Reactividad (U16): la app escribe contra UN paquete — las primitivas
// de @elurjs/core/signals se re-exportan aquí; los internals de core quedan
// fuera del contrato (isSignal usa solo la API pública de Signal).
export {
    signal, effect, computed, constSignal, batch, watch, untrack, nextTick,
    Signal, Computed, Owner, ReactiveCycleError,
    createRoot, getOwner, runWithOwner, onCleanup,
} from "@elurjs/core/signals";
export type { OwnerLike, Disposable } from "@elurjs/core/signals";
import { Owner as _Owner, getOwner as _getOwner, runWithOwner as _runWithOwner } from "@elurjs/core/signals";
import type { OwnerLike as _OwnerLike } from "@elurjs/core/signals";

/** Alias de `getOwner()` para inspección del owner reactivo actual. */
export const getCurrentOwner = _getOwner;

/** Scope reactivo explícito respaldado por `Owner` de `@elurjs/core` (v4). */
export interface ReactiveScope {
    readonly owner: _Owner;
    run<T>(fn: () => T): T;
    dispose(): void;
}

/** Crea un `ReactiveScope` poseído por `parent` (o por el owner activo). */
export function createScope(parent?: _OwnerLike | null): ReactiveScope {
    const owner = parent !== undefined
        ? _runWithOwner(parent, () => new _Owner())
        : new _Owner();
    return {
        owner,
        run: <T>(fn: () => T): T => _runWithOwner(owner, fn),
        dispose: (): void => { owner.dispose(); },
    };
}

// Capa 0 — IR + authoring
export * from "./ir/schema";
export * from "./ir/events";
export { ui, repeat } from "./ir/ui";
export type { UIResult } from "./ir/ui";
export { elurExpr, elurMachine } from "./sdui/codegenRuntime";
export type {
    ElurMachineSignal, ElurMachineSpec, ElurMachineTransition,
} from "./sdui/codegenRuntime";

// Capa 3 — transporte + reconciler
export * from "./transport/format";
export { createReconciler } from "./reconciler/reconciler";
export type { ReconcilerOptions } from "./reconciler/reconciler";

// Capa 4 — backends (lado JS del aplicador por plataforma)
export { createEmbeddedHost } from "./backends/native";
export type { EmbeddedHost } from "./backends/native";

// Capa 6 — worklets (ADR-0025)
export * from "./animations";

// §12 — Router universal (superficie completa de ./router)
export * from "./router";
export type { AppResult, RoutedApp, ScreenCtx } from "./router/screen-host";

// ADR-0200 — overlays declarativos (modal/bottom sheet/toast/back).
export * from "./overlays";

// ADR-0203 — primitivas headless (Tabs/Accordion/Select/PinInput).
export * from "./primitives";

// §6.2 — Módulos nativos
export * from "./native/manifest";
export {
    defineNativeModule,
    createModuleRuntime,
    moduleError,
} from "./native/module";
export type {
    ModuleRuntime,
    ModuleHandle,
    Invocation,
    CommandBridge,
    ModuleEvent,
    ModuleHello,
    ModuleEntry,
    ModuleNegotiation,
} from "./native/module";
export {
    defToPluginManifest,
    verifyPluginManifest,
    checkPluginManifestShape,
    checkDuplicateCapabilities,
} from "./native/pluginManifest";

// ADR-0101 — plataforma como constante de build (__ELUR_PLATFORM__)
export { Platform, PLATFORM_FILE_ORDER } from "./platform";
export type { PlatformName } from "./platform";

// U16/ADR-0070 — modelo público de aplicación + mount embebido
// (la superficie web DOM-bound vive en ./web — ver src/web.ts)
export * from "./app";

// ADR-0132 — tema declarativo y esquema del SO (DOM-free)
export { createTheme, systemColorScheme, setSystemColorScheme } from "./style/theme";
export type { Theme, ThemeSpec, ColorScheme } from "./style/theme";

// Baseline WinterTC (ECMA-429) para motores embebidos
export {
    ElurEvent,
    ElurCustomEvent,
    ElurEventTarget,
    ElurAbortSignal,
    ElurAbortController,
    ElurURLSearchParams,
    ElurURL,
    ElurTextEncoder,
    ElurTextDecoder,
    elurGetRandomValues,
    elurRandomUUID,
    elurStructuredClone,
    installWinterTCGlobals,
} from "./runtime/wintertc-globals";

export {
    HTTP_MAX_BODY,
    HTTP_MODULE,
    HTTP_TIMEOUT_MS,
    httpModuleDef,
    httpTransport,
    declareHttpModule,
    ElurBlob,
    ElurFile,
    ElurFormData,
    encodeMultipartFormData,
    ElurHeaders,
    ElurRequest,
    ElurResponse,
    universalFetch,
    universalFetch as fetch,
    setHttpBaseUrl,
    getHttpBaseUrl,
    setHttpAdapter,
    resolveHttpUrl,
    installFetchGlobals,
} from "./native/http";
export type {
    HttpRequest,
    HttpResponse,
    HeadersInitType,
    FetchRequestInit,
    FormDataEntryValue,
    ResponseInitDict,
} from "./native/http";

// ADR-0242 — OAuth 2.0 PKCE y capa reactiva useQuery/useMutation
// (selector nativo de archivos/imágenes vive en el paquete opcional `@elurjs/files`)
export * from "./auth";
export * from "./data";

export * from "./forms";
export * from "./store";
export * from "./context";
export * from "./runtime/environment";

// i18n es paquete propio desde ADR-0078 — import { createI18n } from
// "@elurjs/i18n". El framework solo transporta el canal de módulos.
