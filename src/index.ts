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
export {};
