// @elurjs/universal/web — superficie pública del target web (DOM).
// Separada del index DOM-free (U16, ADR-0070): importar el core nunca
// arrastra código browser a QuickJS/Hermes; quien monta en DOM importa
// este subpath.

export * from "./index";

export {
    renderIR,
    createWebApplier,
    registerPlatformView,
    trackDetachedScreen,
    registerTransition,
    attachSwipeBack,
    applyNavTransition,
    playAnimation,
    playExitAnimation,
    replayCanvas,
    applyTransformKey,
    isTransformKey,
} from "./backends/web";
export type { RenderOptions, SwipeBackHooks, AnimationSpec } from "./backends/web";

export { hydrateUniversal } from "./backends/web/hydrate";
export type { HydrateOptions } from "./backends/web/hydrate";

export { createWebHistoryAdapter } from "./adapters/web-history";
export type { WebHistoryOptions } from "./adapters/web-history";

export { mountWebApp } from "./app/web";
export type { WebAppServices } from "./app/web";
