# ADR-0141 — Build SSR autocontenido (`--ssr` en `elur build`/`dev --target web`)

Estado: implementado — 2026-10-07. Sin cambio de contrato: es tooling.

## Contexto

El SSR universal (ADR-0137, `src/adapters/kit-ssr.ts`) solo era usable
escribiendo un `serve.ts` a mano — Mareas lleva el suyo. Un desarrollador
común espera `build --ssr` que emita un artefacto ejecutable, y `dev --ssr`
que reconstruya y reinicie el server al guardar.

## Decisión

- `bun cli/elur.mjs build --target web --ssr --app <entry> [--config <elur.app.json>]`
  delega en `cli/build-ssr.mjs`, que emite en `<app>/dist/ssr/`:
  - `server.js` — bundle Bun autocontenido: rutas preescaneadas
    (`scanRoutes` inyectadas por define, sin fs en runtime),
    `handleSsrRequest` (ADR-0142) + estáticos `/_elur/*` y `/fonts/*`.
  - `_elur/` — assets estáticos de la SPA hidratable.
  - `elur.client.js` — bundle cliente (`target: "browser"`) que hidrata
    sobre el DOM SSR.
  - `fonts/` — fuentes registradas por `config.fonts`.
- `elur dev --target web --ssr` corre el mismo build en watch y reinicia
  el `bun dist/ssr/server.js` spawn al detectar cambios (puerto por
  `--port`, default 3999).
- El server bundle externaliza peers de desarrollo (`vite`,
  `@vitejs/devtools`, `vitest`) — `@elurjs/kit` los importa de forma
  estática para el lado dev y no pueden entrar en el artefacto.
- `kit-ssr.ts` acepta `routes` preescaneadas además de `routesDir` — el
  bundle es reubicable y no depende del cwd.

## Alternativas descartadas

- Emitir el server como worker/service-worker: rompe `Bun.serve` y la
  lectura de assets desde fs — sobreingeniería para el objetivo.
- Reusar `serve.ts` del ejemplo como plantilla: copia código a cada app;
  el build genera el wiring, que es lo que el usuario no debería escribir.
