// Barrel DOM-free del modelo de aplicación (U16, ADR-0070) — entrada
// del bundle elurMount.js para motores embebidos. La superficie web
// (mountWebApp) vive en ../web.ts — DOM-bound, fuera de este barrel.

export { defineApp } from "./types";
export { clock, setDebugNow } from "./clock";
export { createTheme, systemColorScheme, setSystemColorScheme } from "../style/theme";
export type { Theme, ThemeSpec, ColorScheme } from "../style/theme";
export type { AppDefinition, HostServices, MountHandle, AppStateContract } from "./types";
export { mountEmbeddedApp } from "./embedded";
export type { EmbeddedMountHandle } from "./embedded";
export { defaultEmbeddedLoadData } from "./load-data";
export type { DefaultLoadDataArgs } from "./load-data";
export {
    STATE_SNAPSHOT_VERSION,
    STATE_SNAPSHOT_MIN_VERSION,
    stateModuleDef,
    snapshotNavStack,
    snapshotState,
    restoreNavStack,
    loadRestoreSnapshot,
    persistSnapshot,
} from "./state";
export type { StateSnapshot, NavStackSnapshot } from "./state";
