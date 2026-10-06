# ADR-0137 — SSG universal: `buildUniversalStatic`, `generateStaticParams` y `elur build --target web --ssg`

Estado: implementado — 2026-10-06. Aditivo: nuevo `src/adapters/kit-ssg.ts`,
`cli/build-ssg.mjs`, flag `--ssg` del build web, flag `--static` de
gen-ssr-client y opción `staticSite` de `hydrateUniversal`. Sin cambio
de wire ni de contratos existentes.

## Contexto

El documento v5.0 §13 y `IMPLEMENTACION-NATIVA-v5.md` D03 declaraban SSG
implementado, pero `build()` de kit solo cubre páginas `html``` — nada
pre-renderizaba páginas `ui```. Una app universal no podía publicarse en
hosting estático (Netlify/S3/Pages) sin servidor SSR.

## Decisión

- **`buildUniversalStatic(opts)`** (`src/adapters/kit-ssg.ts`): corre el
  mismo pipeline que el handler SSR — `kitRoutesToUniversal` +
  `renderUniversalBody` con streaming desactivado — por cada URL
  concreta, y envuelve en `documentShell` con el mismo tratamiento de
  `<head>` (hoja base, `@font-face`, reglas `data-elur-states`,
  metadata por página). Devuelve `{pages, skipped, urls}`; el caller
  escribe `outDir/<ruta>/index.html`.
- **`generateStaticParams`** (firma ya definida por kit): en un page.ts
  de ruta dinámica expande `:param`/`:param*` a URLs concretas
  (`expandStaticPath`); sin el export la ruta se reporta
  `no-static-params` y no se emite — una ruta con params nunca se
  prerenderiza vacía. Params de segmento requerido ausentes o array en
  segmento simple → `params-missing`.
- **`renderEndpoint: false`** en el shell: el meta `elur:render-endpoint`
  "off" evita que el router cliente sondee endpoints que no existen.
- **`staticSite` en `hydrateUniversal`** (+ `--static` de
  gen-ssr-client): en una navegación SPA a una página `hasLoader` no
  existe `/__elur-js/data` — `loadData` delega a `location.assign(url)`
  (navegación de documento al HTML pre-renderizado, que lleva su propio
  `elur-data`). La promesa queda pendiente a propósito: la descarga del
  documento desmonta la página antes de que una mount degradada pinte.
- **`cli/build-ssg.mjs`**: scanRoutes → buildUniversalStatic → escribe
  páginas; genera el cliente con gen-ssr-client `--static` →
  `Bun.build` → `_elur/hydrate.js`; copia `fonts[]` a `_elur/fonts/`,
  `public/` a la raíz y `sitemap.xml` vía `generateSitemapFromRoutes`
  de kit cuando hay `site` (en config o `--site`). `--shells` apunta a
  un módulo con `export const shells` (routes.gen.ts sirve).
- **CLI**: `elur build --target web --ssg --app <appDir>`.

## Alternativas descartadas

- Renderer paralelo al de SSR: duplicaría la secuencia de ops del
  invariante de adopción — reusar `renderUniversalBody` garantiza que el
  HTML estático hidrata byte a byte igual que el SSR.
- `location.assign` en `onDelegate` en vez de `loadData`: onDelegate es
  para páginas kit (otro pipeline); el punto exacto donde falta la data
  es `loadData` — delegar ahí cubre también restores y prefetches.
- ISR/`revalidate` en estático: sin servidor no hay revalidación — la
  regeneración es un rebuild (documentado).

## Limitaciones

- Server actions (`page.action.ts`) y streaming (`loading.ts`)
  requieren SSR — en estático se omiten (las páginas kit se reportan
  `skipped: "kit"`; para ellas existe `build()` de kit).
- Los loaders (`page.data.ts`) corren en build — data dinámica por
  request queda congelada en el HTML generado.
- `generateStaticParams` corre en el proceso de build con imports del
  app — un side-effect en module scope del page.ts se ejecuta en build.

## Verificación (2026-10-06)

- `tests/unit/test-ssg.test.ts` (4): expansión de `:param`/catch-all,
  `urlToFile`, pre-render con `generateStaticParams` + metadata + nav
  state + `render-endpoint off`, skip `no-static-params`.
- `test-hydration-universal.test.ts`: `staticSite` no llama a
  `/__elur-js/data` en navegación a ruta con loader.
- E2E en `examples/mareas`: 2 páginas emitidas (`/`, `/ajustes`),
  `/puerto/:id` omitida sin `generateStaticParams`, sitemap generado,
  cliente `staticSite:true` embebido (228 KB).
- Metadata en streaming: el chunk resuelto swapea tags
  `data-elur-head` (primer chunk con `title` del handler — §3.15).
