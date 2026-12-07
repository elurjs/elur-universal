// Variante web del barrel (ADR-0101): en bundles --platform web, el resolver
// elige este archivo sobre index.ts y auto-registra el módulo "secure_storage" en Web.
import "./web";
export * from "./index.js";
