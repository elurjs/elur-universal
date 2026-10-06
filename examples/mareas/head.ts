// head.ts — headLinks declarativos de la app web (ADR-0141).
// Convención: <appRoot>/head.ts se auto-detecta en `elur build --ssr` y
// lo importa también serve.ts — una sola fuente para el <head> extra.
import { LIGHT_DAY, PAPER_DAY, PAPER_NIGHT } from "./theme";

export const headLinks = [
    `<meta name="theme-color" content="${PAPER_DAY}" />`,
    `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${PAPER_DAY}"/><rect x="3" y="7" width="2" height="6" fill="#1F6F8B"/><rect x="7" y="4" width="2" height="9" fill="${LIGHT_DAY}"/><rect x="11" y="6" width="2" height="7" fill="#1F6F8B"/></svg>`)}" />`,
    // Fondo anti-flash: el handler marca <html data-elur-scheme> con el
    // esquema negociado y esta regla sigue la paleta.
    `<style>html,body{background:${PAPER_DAY}}html[data-elur-scheme=dark],html[data-elur-scheme=dark] body{background:${PAPER_NIGHT}}</style>`,
];
