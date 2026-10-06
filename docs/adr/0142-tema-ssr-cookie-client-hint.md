# ADR-0142 — Esquema de color en SSR por cookie / `Sec-CH-Prefers-Color-Scheme`

Estado: implementado — 2026-10-07. API pública nueva en `createTheme` y
`handleSsrRequest`; sin bump de wire/IR (no toca contratos serializados).

## Contexto

SSR renderizaba siempre con el esquema por defecto y el cliente
recoloreaba tras hidratar → flash de tema claro en usuarios dark-mode.
El esquema persistido vivía en kv/localStorage — inaccesible al servidor
sin una señal en la request.

## Decisión

- `createTheme({ cookie: "<name>" })` (en `src/dom/theme.ts`, DOM-free):
  - en cliente siembra el valor inicial desde `document.cookie` antes de
    que kv resuelva — sin flash de hidratación;
  - expone `schemeCookieSink`: backend que persista el esquema lo invoca.
- `src/backends/web/` registra el sink — escribe la cookie
  (`path=/;max-age=31536000;SameSite=Lax`) cada vez que el tema cambia.
- `handleSsrRequest({ schemeCookie })` en `kit-ssr.ts`:
  - resuelve el esquema por request: cookie → `Sec-CH-Prefers-Color-Scheme`
    → default;
  - llama `setSystemColorScheme(scheme)` antes de renderizar — los
    computeds del tema resuelven dark/light en el server;
  - emite `<html data-elur-scheme="dark|light">` — el CSS anti-flash de
    la app (`html[data-elur-scheme=dark]{background:…}`) reacciona al
    esquema real, no a un valor fijo;
  - responde `Vary: Cookie, Sec-CH-Prefers-Color-Scheme`,
    `Accept-CH: Sec-CH-Prefers-Color-Scheme` y `Critical-CH: …` — el
    browser reintenta con el hint en la primera visita y los caches
    variant correctamente.
- El stream SSR hereda el esquema (mismo `<html>` del shell).

## Alternativas descartadas

- Solo `prefers-color-scheme` vía CSS `@media`: el esquema *persistido
  por el usuario* (opción "Noche" de Mareas) no existe como media query —
  la cookie es el único canal fiable para preferencia explícita.
- Solo client-hint sin cookie: Chromium no envía el hint salvo que el
  server pida `Accept-CH`/`Critical-CH`, y Firefox/Safari no lo soportan —
  la cookie cubre ambos casos y el hint reduce la primera visita.
