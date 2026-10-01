# ADR-0101 — Resolución por plataforma en build + `Platform` constante + `mountApp`

Estado: implementado — 2026-09-30

## Contexto

La app tiene un composition root por plataforma (`entry.android.ts` /
`entry.web.ts` casi idénticos) y ninguna forma de seleccionar código por
target que no sea un `if` de runtime. RN/Metro resuelve
`X.<platform>.js` al empaquetar (el archivo ajeno ni entra al bundle) y
`Platform.OS` como constante de runtime; Flutter usa conditional
imports; Capacitor, campo `web:`. Falta el equivalente.

## Decisión

Tres piezas de la misma capa (spec `modelo-de-consumo.md` §5–§7):

1. **Resolución de archivos por target**: al empaquetar para T, el
   resolver elige `X.<t>.ts` → `X.native.ts` → `X.ts` (`web` no usa
   `native`; desktop futuro sí). Plugin `onResolve` de `bun build` en
   `gen-bundle`/`elur build` — el archivo ajeno no entra al grafo.
   Imports con extensión explícita y `node_modules` externos intactos;
   colisión misma-especificidad → gana la más específica + warning.

2. **`Platform` como constante de build**: `--define
   __ELUR_PLATFORM__='"android"'` — `Platform.OS`/`isX`/`select` se
   sustituyen por el literal y las ramas muertas se eliminan del
   artefacto (mejor que RN: `Platform.OS` runtime embarca todas las
   ramas). Fallback por `typeof` (`ElurBridge`/`document`/`"node"`) para
   tests y contexts sin bundle.

3. **`mountApp` unificado**: una facade cuya impl se resuelve por la
   pieza 1 (`mount.android.ts` = embedded+flush, `mount.web.ts` =
   DOM+container `#root`). Un solo `entry.ts` para todas las
   plataformas.

## Consecuencias

- Entry por plataforma desaparece — el composition root deja de ser
  código duplicado por target.
- `Platform.select({android:…, default:…})` compila a la rama elegida;
  el else muerto no embarca en el HBC — ahorro real en bundle embebido.
- Habilita convención `X.web.ts` como fallback de paquete resuelto por
  nombre (además del `fallback.web` explícito del def).
- Implementado: `cli/platform-plugin.mjs` (resolución `X.<p>.ts` →
  `X.native.ts` → `X.ts`, extensiones explícitas literales),
  `src/platform.ts` (`Platform` + `__ELUR_PLATFORM__` + fallback
  runtime), `src/app/mount.<p>.ts` (`mountApp` unificado),
  `examples/*/entry.ts` único.
