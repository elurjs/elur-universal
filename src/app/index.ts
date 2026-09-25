// Barrel DOM-free del modelo de aplicación (U16, ADR-0070) — entrada
// del bundle elurMount.js para motores embebidos. La superficie web
// (mountWebApp) vive en ../web.ts — DOM-bound, fuera de este barrel.

export { defineApp } from "./types";
export type { AppDefinition, HostServices, MountHandle } from "./types";
export { mountEmbeddedApp } from "./embedded";
export type { EmbeddedMountHandle } from "./embedded";
