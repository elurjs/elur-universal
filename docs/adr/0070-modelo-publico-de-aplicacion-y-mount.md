# ADR-0070 — Modelo público de aplicación y composition root común (U16)

**Estado**: aceptado · **Fecha**: 2025-09-24 · **Cierra**: U16 (parcial V17)

## Contexto

La auditoría (§V17) encontró que no existe un modelo público de
aplicación: cada target cableaba a mano su composition root —
`targets/web/main.ts` y `targets/android/entry.ts` importaban
`createApp` de `examples/`, construían handlers/hosts, y ramificaban
`"router" in app` con lógica duplicada divergente:

- El entry web perdía `location.search` en el push inicial
  (`push(location.pathname)` mientras el adapter emitía
  `pathname + search` en popstate — inconsistente).
- Su `loadData` devolvía `undefined` ante HTTP !ok: el error se tragaba
  en silencio en vez de llegar a `onError` (contrato V08) como hace el
  path de hydrate.
- El swipe-back se enganchaba tras `push()` sin esperar `settled()` ni
  el frame del applier — el `querySelector` del shell podía correr
  antes de que el DOM existiera.
- `createWebHistoryAdapter` ya soportaba `deferRestore` settle-aware
  (V10) pero nadie lo cableaba.
- La detección de signals leía campos privados de Core (`_value`,
  `_subs`) — contrato implícito con la implementación, no con la API.

## Decisión

1. **`src/app/` — modelo público de aplicación.**
   `AppDefinition` (= `AppResult`: documento estático `UIResult` o app
   routed `{router, routes, shells?, handlers}`) es lo que la app
   entrega al target. `defineApp(app)` valida en authoring y devuelve
   identidad. `HostServices` declara los servicios que el host aporta
   (loadData, importer, onError, onDelegate, data SSR, initialUrl);
   las capacidades NO viven aquí — `nativeList` la lee el mount del
   propio `host.versions().caps` (ADR-0054).

2. **Dos mounts, uno por entorno.**
   - `mountEmbeddedApp(app, services?)` (DOM-free, `src/app/embedded.ts`)
     crea el `EmbeddedHost`, monta ScreenHost (routed) o reconciler
     (documento), instala los handlers reservados `__elur_back` /
     `__elur_swipe_*` / `__elur_deeplink` y hace el push inicial.
     Bundle `elurMount.js` expone `mountEmbeddedApp`/`defineApp` a
     QuickJS/Hermes.
   - `mountWebApp(app, container, services?)` (`src/app/web.ts`,
     subpath `@elurjs/universal/web`) crea applier + ScreenHost +
     history adapter con `deferRestore` = `settled()+rAF`, hace el push
     inicial con `location.pathname + location.search`, espera
     `settled()` + un rAF antes de instalar swipe-back, y su
     `loadData` por defecto LANZA en !ok → `onError` (montaje
     degradado, consistente con hydrate).
   - La hidratación SSR queda como modo aparte (`hydrateUniversal`) —
     adopción de DOM existente, no composición nueva.

3. **`isSignal` por API pública** (`src/ir/schema.ts`): el guard
   compartido entre `ui.ts` y `reconciler.ts` verifica `value` +
   `peek()` + `update()` — la superficie pública de `Signal` de Core
   3.6.2 — en vez de `_value`/`_subs` privados.

4. **Exports completos + `exports` map.** `src/index.ts` exporta la
   superficie soportada (ir, events, transport, reconciler, router,
   backend embebido, animations, native modules, reactividad de Core
   re-exportada, app). `package.json` declara `exports`:
   `"."` → `src/index.ts` (DOM-free), `"./web"` → `src/web.ts` —
   el código DOM nunca entra al grafo del core.

## Consecuencias

- Los composition roots quedan en ~10 líneas (`targets/web/main.ts`,
  `targets/android/entry.ts`): app → mount → flush. El wiring divergente
  desaparece; los fixes del entry web quedan en un solo lugar.
- `tests/fixtures/public-app/` compila consumiendo SOLO
  `@elurjs/universal` y `@elurjs/universal/web` — si una API necesaria
  deja de exportarse, el typecheck lo rompe en el fixture.
- `mountEmbeddedApp` corre en parity (`tests/parity/mount-embedded.js`,
  12 asserts en QuickJS y Hermes): DOM-free verificado en engine real.
- Versión: no hay bump de IR/ABI — la superficie JS pública no cambia
  contratos de wire. `package.json` sigue `private` con `exports`: el
  mapa define la superficie; publicar es decisión aparte.

## Alternativas descartadas

- **Un solo `mountApp` polimórfico**: el split DOM/DOM-free es
  estructural, no opcional — un mount que importe applier DOM rompería
  QuickJS. Dos entry points con nombre explícito (`mountEmbeddedApp` /
  `mountWebApp`) es más honesto que un flag.
- **`AppDefinition` con tag `kind`**: `"router" in app` ya discrimina;
  un segundo discriminante duplicaría estado sin ganar nada.
- **`nativeList` en `HostServices`**: la cap es hecho del host
  (`versions().caps`), no servicio inyectable — leerla del host evita
  que un composition root la declare mal (ADR-0054).
