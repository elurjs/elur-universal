# ADR-0042 — Endpoint `/__elur-js/data` endurecido + `meta.hasLoader` generado (V08)

## Estado

Aceptado — 2026-09-20.

## Contexto

R3.6 introdujo data por entry (`dataUrl`, `loadData`, endpoint de
datos). La auditoría encontró que la integración quedaba a medias:

- `gen-ssr-client` no emitía `meta.hasLoader`: el ScreenHost nunca
  invocaría `loadData` en navegación SPA para rutas con `page.data.ts`
  — el contrato existía pero el codegen no lo conectaba.
- El endpoint aceptaba targets absolutos de otro origen (resolvía su
  pathname contra rutas locales), lanzaba `TypeError` fuera del
  boundary HTTP con target malformado, entregaba al loader el Request
  del endpoint (su `request.url` era `/__elur-js/data?...`, no la
  página), no declaraba `Cache-Control` y devolvía el mensaje interno
  del error al cliente (500 con `e.message` — rutas, queries, secretos).
- El streaming SSR también enviaba el mensaje interno al cliente en un
  `console.error` inline.
- El cliente convertía cualquier HTTP !ok en `undefined` — un loader
  caído era indistinguible de "sin data".

## Decisión

### 1. Manifiesto cliente con flag, sin paths de servidor

`gen-ssr-client` emite `meta: { hasLoader: true }` cuando `scanRoutes`
reporta `dataPath`. El `dataPath` **nunca** se serializa al cliente —
es un path de módulo de servidor (page.data.ts puede tocar DB/fs).

### 2. Política del endpoint

- Target debe resolver al **mismo origen** — absoluto cross-origin →
  400. Malformado → 400 (el `new URL` va dentro del boundary).
- El loader recibe `new Request(targetUrl, request)`: `request.url` es
  la página destino y hereda los headers del cliente (cookies/auth).
  `signal` se pasa también para que el loader pueda abortar trabajo.
- `cache-control: no-store` en toda respuesta — la data puede ser por
  usuario; ni CDN ni browser deben reusarla entre sesiones.
- Errores del loader → `{error:"loader failed"}` + log con detalle en
  servidor. Ninguna respuesta filtra `e.message`.
- `request.signal.aborted` antes de importar → 503 sin correr trabajo.
- Streaming: el chunk de error boundary lleva el aviso genérico; el
  detalle se loguea en servidor (`console.error`).

### 3. Errores públicos en el cliente

`loadData` web lanza `Error` con `.status` en HTTP !ok. `ScreenHost`
ganó `opts.onError(err, entry)`: errores de loadData se reportan y la
entry monta degradada con `ctx.data === undefined` — nunca un rechazo
silencioso ni un sync entero muerto por un loader. `void sync()` pasó a
`sync().catch(reportError)` — importer/factory que lanzan ya no son
unhandled rejections.

## Consecuencias

- Navegación SPA a ruta con loader funciona con el cliente generado
  (antes solo funcionaba con meta añadida a mano en tests).
- Requests directas al endpoint: autorización queda a cargo del loader
  (recibe cookies del cliente via Request sintético) — el endpoint no
  es un proxy a orígenes arbitrarios ni un oráculo de rutas internas.
- Tests: `test-kit-ssr-universal` cubre cross-origin/malformed/
  no-store/request sintético/error genérico; `test-gen-ssr-client`
  cubre `hasLoader` emitido sin `dataPath`.
