# ADR-0133 — Navegación: `app/` como fuente única de rutas, `href` que navega y tabs con chrome propio

Estado: implementado — 2026-10-06. `gen-routes` es tooling nuevo; `href`
con navegación implícita y `ShellDef.chrome` son aditivos al contrato
(`PROPS_CAPABILITY` / `RouteTable`), sin bump de ABI.

## Contexto

Mareas mantenía **dos** fuentes de rutas: la tabla de `app.ts` para
Android y las páginas por fichero en `app/` para el SSR — cada ruta se
declaraba dos veces y podían divergir. Además:

- Todo enlace duplicaba el destino: `href` (semántico, para SSR/web)
  **y** `@press` con `router.push` (para Android) — un desarrollador
  escribe uno.
- `kind:"tabs"` siempre pintaba el chrome nativo/web del shell; Mareas
  quería su propia barra de pestañas estilizada.
- Una URL externa no tenía salida: el router solo conoce rutas internas.

## Decisión

- **`elur gen-routes --app <dir> --out routes.gen.ts`**
  (`cli/gen-routes.mjs`): escanea el mismo `app/` que `scanRoutes` usa
  para SSR y emite un `RouteRecord[]` **lazy** (`page: () => import(…)`),
  shells por defecto o importados de `app/shells.ts`, layouts compuestos
  en el mismo orden que el SSR (el más profundo envuelve primero) y
  **omite los `page.data` server-only** — nunca entran al bundle nativo.
  Una fuente para SSR, hidratación, SPA y `mountApp`.
- **`href` navegable sin `@press`** (`ui```): si el autor no declaró
  `@press`, `href` instala un navigator (`setLinkNavigator`) que el
  screen-host conecta al router — interna → `router.push`, externa →
  `ElurBridge.openUrl` (Android: `Intent.ACTION_VIEW`; web: navegación
  nativa del `<a>`, ver ADR-0126). `@press` explícito siempre gana.
- **`ShellDef.chrome?: "native" | "none"`**: con `none` el shell de tabs
  no pinta chrome propio — la app dibuja su barra; el router conserva la
  semántica de pila por pestaña. Respetado en web, SSR y Android.

## Alternativas descartadas

- Tabla de rutas como fuente y `app/` generado: invierte la propiedad —
  `app/` ya es lo que el SSR necesita (loaders server-only separados por
  fichero); generar la tabla de mantiene la misma verdad.
- `chrome` como prop runtime del nodo `shell`: el chrome es decisión del
  *shell* (definición de rutas), no de una pantalla concreta.

## Limitaciones

- `openUrl` en Android requiere que el intent resuelva; sin app capaz es
  no-op silencioso.
- Con `chrome:"none"` la app es responsable de indicar la pestaña activa
  (typ. `stateStyle.selected`).

## Verificación (2026-10-06)

- `tests/unit/test-gen-routes.test.ts` (3): lazy imports, orden de
  layouts, exclusión de loaders server.
- `tests/unit/test-link-nav.test.ts`, `test-shell-chrome.test.ts` (4).
- Mareas consume `routes.gen.ts` generado — las tres rutas (`/`,
  `/ajustes`, `/puerto/:id`) sin tabla manual.
