# ADR-0209 — `loadData` nativo por defecto

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`mountWebApp` inyecta `defaultWebLoadData` (GET
`/__elur-js/data?url=<entry>`), pero `mountEmbeddedApp` pasaba
`services.loadData` sin default. Una app routed con `meta.hasLoader`
en Android/Linux montaba la entry **sin data** salvo que el consumidor
escribiera su propio loader. La auditoría lo marcó como API de papel
(P1.6).

## Decisión

Nuevo `defaultEmbeddedLoadData` en `src/app/load-data.ts`:

- endpoint: `meta.dataPath` de la ruta o `/__elur-js/data`;
- query: `?url=<entry>` (o `&url=` si el endpoint ya trae query);
- respuesta: `{ data }`;
- `!res.ok` → lanza `[elur] loadData <url>: HTTP <status>`; el
  ScreenHost lo reporta por `onError` y la entry monta degradada (V08),
  nunca un fallo silencioso;
- URL relativa resuelta por `baseUrl` (`setHttpBaseUrl` /
  `elur.app.json`) o `location.origin`; sin base, el error nativo de
  `resolveHttpUrl` explica cómo configurarla.

`mountEmbeddedApp` usa `services.loadData ?? defaultEmbeddedLoadData`.
El loader se exporta desde `@elurjs/universal/app/mount` y
`elurMount.js` para reutilizarlo o envolverlo.

## Alternativas descartadas

- **Derivar el endpoint del `dataUrl` SSR** — `dataUrl` identifica los
  datos de la entry inicial, no un endpoint por ruta; usarlo para todas
  las navegaciones inventaría una convención que el servidor no tiene.
- **Tragar `!ok` como `undefined`** — ocultaba fallos; V08 ya definió
  error visible + entry degradada.
- **Forzar `baseUrl` desde el origin de `dataUrl`** — una app puede
  servir datos desde otro host/CDN; la configuración explícita gana.

## Consecuencias

- Apps nativas routed con `baseUrl` configurado obtienen loaders SPA
  sin escribir código.
- Sin `baseUrl` el fallo es explícito y accionable.
- El contrato del endpoint es el mismo que web; un servidor
  `createUniversalSsrHandler` sirve ambos.
- No hay caché/dedupe en el loader (eso pertenece a `@elurjs/query`,
  P1.4).

## Verificación

- `tests/unit/test-app-load-data.test.ts` — URL encoded, `dataPath`
  con query, HTTP no-ok y falta de baseUrl (4 casos).
- `bun run typecheck` y suite unitaria.
