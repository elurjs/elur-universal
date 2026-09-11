/**
 * @elurjs/universal — Elur Universal
 *
 * Superficie pública del framework. Un IR, un reconciler, backends puros.
 *
 * Capas (ver documento maestro v4.1):
 *   Capa 0  ./ir            IR universal + builder ui``
 *   Capa 2  ./engine        contrato JsBridge + entry embebido
 *   Capa 3  ./reconciler    IR + signals → display list ops (DOM-free)
 *           ./transport     display list binario / JSON debug
 *   Capa 4  ./backends      aplicadores puros (web/DOM, spec nativos)
 *   Capa 5  ./layout        Yoga
 *   Capa 6  ./animations    worklets (Phase 1.5)
 *   §6.2    ./native        defineNativeModule + plugin manifest
 *   §12     ./router        router universal (core + adapters)
 *           ./hydration     marcadores data-elur + hydrate()
 */
// Capa 0 — IR + authoring
export * from "./ir/schema";
export * from "./ir/events";
export { ui } from "./ir/ui";
export type { UIResult } from "./ir/ui";

// Capa 2/3 — transporte + reconciler + host embebido
export * from "./transport/format";
export { createReconciler } from "./reconciler/reconciler";
export { createEmbeddedHost } from "./engine/host";
export type { EmbeddedHost } from "./engine/host";

// §12 — Router universal
export * from "./router/types";
export { defineRoutes, defineShells } from "./router/table";

// §6.2 — Módulos nativos
export * from "./native/manifest";
