# ADR-0126 — Documento web: metadata por página, `<head>` configurable y enlaces reales

Estado: implementado — 2026-10-05. Sin cambio de ABI. `href` entra en la matriz
de props portables (aditivo); el resto es API del handler SSR y del backend web.

## Contexto

Construyendo `examples/mareas` con SSR (propuesta `dx-y-paridad.md`):

1. Toda página universal (`ui```) se servía con `<title>Elur Universal</title>`:
   no había forma de declarar título, descripción, canonical u Open Graph — las
   páginas `html``` de kit sí podían (`generateMetadata`).
2. El handler no permitía añadir nada al `<head>` (hoja de estilos global,
   icono, `theme-color`, scripts de arranque) ni atributos a `<html>`, aunque
   `documentShell` de kit los soporta.
3. No existían enlaces reales: `href` no estaba en `PROPS_CAPABILITY` (strict lo
   eliminaba) y un clic sobre un `<a href>` con `@press` hacía navegación de
   documento completa además de la del router.

## Decisión

- **`generateMetadata` en páginas universales** (misma convención que kit):
  `renderUniversalBody` la invoca tras el loader con `{ params, searchParams,
  data, request }` y devuelve `metadata`; el handler la pasa a `documentShell`
  (`<title>`, description, canonical, robots, OG, Twitter).
- **Opciones de documento en `createUniversalSsrHandler`**: `title` (por
  defecto cuando la página no declara metadata), `headLinks`, `headScripts`,
  `htmlAttributes` — passthrough a `documentShell`, también en el shell del
  streaming.
- **`href` portable**: `web: exact` (con `as="a"` → `<a href>` rastreable, en
  SSR y cliente), `android: approx` (se ignora; la navegación va por `@press`).
- **Clic plano en enlace**: el listener de `press` del backend web hace
  `preventDefault()` cuando el elemento es un `<a href>`, botón principal, sin
  modificadores (Ctrl/Meta/Shift/Alt) y sin `target` externo — el router
  resuelve la navegación sin recargar; abrir en pestaña nueva conserva el
  comportamiento nativo.

## Limitaciones

- En streaming (`loading.ts`) el primer chunk usa el `title` del handler: la
  metadata de la página llega después (propuesta §3.15).
- Android ignora `href`: cada enlace necesita también `@press` hasta que el
  screen-host conecte `href` a la navegación (propuesta §3.10).

## Verificación (2026-10-05)

- `tests/unit/test-kit-ssr-universal.test.ts`: metadata de página +
  `headLinks` + `htmlAttributes` en el HTML servido.
- Playwright sobre Mareas: título y descripción por página, navegación por
  `<a href>` sin recargar el documento (marcador en `window` conservado), back
  del navegador, 0 errores de consola.
- vitest 74/74 archivos (764 tests); paridad 68/68.
