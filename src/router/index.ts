// Router Universal — exports públicos (DOM-free)
export { createRouter, type Router } from "./router";
export { createScreenHost } from "./screen-host";
export { defineRoutes, defineShells } from "./table";
export { resolve, matchUrl, compileRoutes, parseQuery, splitUrl } from "./match";
export { runGuardChain, createGenerationCounter } from "./guards";
export { createRouterState, createEntry, resetEntryCounter } from "./state";
export type {
    RouteRecord,
    ShellDef,
    ShellTab,
    RouteMatch,
    RouteEntry,
    Guard,
    GuardResult,
    HistoryAdapter,
    HistoryIntent,
    NavExecutor,
    NavOp,
    RouterConfig,
    ScreenModule,
    NavStatePayload,
} from "./types";
// Canónicos: ShellKind vive en ir/schema, TransitionSpec en transport/format
export type { ShellKind } from "../ir/schema";
export type { TransitionSpec } from "../transport/format";
export { registerTransition, getTransitionDef, resolveTransitionSpec } from "./transitions";
export type {
    TransitionDef, TransitionEasing, TransitionKeyframes, TransitionProps,
} from "./transitions";
export { NAV_STATE_MIN_VERSION, NAV_STATE_VERSION } from "./types";
export type { RouteLoaderCtx } from "./types";
export {
    onMount,
    onEnter,
    onLeave,
    appState,
    setAppState,
    onScreenOrAppFocus,
} from "./lifecycle";
export type { AppLifecycleState, ScreenLifecycleHook } from "./lifecycle";
