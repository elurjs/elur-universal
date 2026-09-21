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
 *           ./backends/android  → marshaling a ElurBridge (host nativo)
 *   Capa 5  ./layout        Yoga (Phase 1)
 *   Capa 6  ./animations    worklets + runners (ADR-0025)
 *   §6.2    ./native        defineNativeModule + plugin manifest
 *   §12     ./router        router universal (core + adapters)
 *           ./hydration     marcadores data-elur + hydrate()
 *
 * Regla: `src/` = código que corre DENTRO del motor JS (V8/QJS/Hermes).
 * `targets/` = código del host (Kotlin/Gradle/html shell + entry).
 */
// Capa 0 — IR + authoring
export * from "./ir/schema";
export * from "./ir/events";
export { ui } from "./ir/ui";
export type { UIResult } from "./ir/ui";

// Capa 3 — transporte + reconciler
export * from "./transport/format";
export { createReconciler } from "./reconciler/reconciler";

// Capa 4 — backends (lado JS del aplicador por plataforma)
export { createEmbeddedHost } from "./backends/android";
export type { EmbeddedHost } from "./backends/android";

// Capa 6 — worklets (ADR-0025)
export * from "./animations";

// §12 — Router universal
export * from "./router/types";
export { defineRoutes, defineShells } from "./router/table";

// §6.2 — Módulos nativos
export * from "./native/manifest";
export {
    defineNativeModule,
    createModuleRuntime,
} from "./native/module";
export type {
    ModuleRuntime,
    ModuleHandle,
    Invocation,
    CommandBridge,
    ModuleEvent,
} from "./native/module";
