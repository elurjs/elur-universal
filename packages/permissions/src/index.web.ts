// Variante web del barrel (ADR-0101): en bundles --platform web, el resolver
// elige este archivo sobre index.ts y auto-registra el módulo "permissions" en Web.
import "./web";
export * from "./index.js";
