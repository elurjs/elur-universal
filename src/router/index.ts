// Router Universal — exports públicos (DOM-free)
export { createRouter, type Router } from "./router";
export { defineRoutes, defineShells } from "./table";
export { resolve, matchUrl, compileRoutes, parseQuery, splitUrl } from "./match";
export { runGuardChain, createGenerationCounter } from "./guards";
export { createRouterState, createEntry, resetEntryCounter } from "./state";
export type {
    RouteRecord,
    ShellDef,
    ShellKind,
    ShellTab,
    RouteMatch,
    RouteEntry,
    Guard,
    GuardResult,
    HistoryAdapter,
    HistoryIntent,
    NavExecutor,
    NavOp,
    TransitionSpec,
    RouterConfig,
    ScreenModule,
    NavStatePayload,
} from "./types";
export { NAV_STATE_VERSION } from "./types";
