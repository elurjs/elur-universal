# ADR-0019 — SSR universal: `ui`` → HTML semántico + hidratación por adopción

**Estado**: Resuelto (Phase 1 · §1.5) — contrato nuevo, sin cambio de ABI del
Display List (los data-elur-id usan los ids numéricos que el stream ya tiene).

## Contexto

El resolver SSR (`adapters/ssr-resolver.ts`) ya devolvía el `elur-nav-state`
(stack/params/shell/tab serializados), pero el **body** de las páginas
universales no existía como HTML: kit solo renderiza `html`` via
`renderToString`, y las páginas `ui`` devuelven `UIResult` (IR + signals +
handlers). Para SSR web se necesitaba un aplicador que consumiera el MISMO
stream de DisplayOps que el backend DOM y produjera HTML.

Además, elur-kit avanzó a 2.5.x tras la integración de la PoC del router:
el handler unificado ahora hace logging estructurado, `X-Request-ID`,
redirects/rewrites, ISR con stale-while-revalidate, middleware, server
actions, streaming con marcadores, y gating 0 KB JS por página.
Reimplementar eso en el framework sería duplicar el servidor de kit — el
límite correcto es: **kit posee el HTTP/render shell; el framework posee
la semántica de navegación universal y el árbol de la página**.

## Decisión

### Pipeline servidor (`src/ssr/`)

- `html-applicator.ts` (DOM-free): consume DisplayOps → vnode tree →
  HTML semántico. Mismo mapeo que el backend DOM + mejoras de
  semántica/accesibilidad:
  - `text` → tag `as` (default `span`); `button` → `<button>`;
    `text-input` → `<input type=text>`; `switch` → `<input type=checkbox
    role=switch>`; `slider` → `<input type=range>`; `image` → `<img>`;
    `scroll-view` → `<div data-elur-scroll overflow:auto>`;
    `row` → `content-visibility:auto` (virtualización nativa en SSR);
    `platform-view` → `<div data-elur-pv="module:view">` con props en
    `data-elur-pv-props`.
  - `attach-event` → `data-elur-on-<event>="<handler>"` (marcador
    introspectable; SSR no ejecuta handlers).
  - Shell `kind:"tabs"` materializa `<nav data-elur-tabbar>` con
    `<button data-elur-tab>` — paridad con `materializeShell` web.
- El prop `as` llega por `update-props` (el `create-node` ya fijó el tag
  por defecto del tipo IR). Los aplicadores DOM (`backends/web` y el
  hidratante) hacen **swap del elemento** cuando `as` difiere del tag
  actual: crean el tag nuevo, copian atributos + children, `replaceWith`
  y actualizan `elementMap`. Ocurre en mount antes de
  `attach-event`/`insert-child`, así que listeners y children caen en el
  nodo nuevo. En hidratación el nodo adoptado ya trae el tag correcto →
  no-op; el swap solo cubre mismatch SSR o nodos client-only.
  Invariante: el tag semántico es el mismo en SSR, hidratación y
  navegación SPA.
- `render-page.ts` — `renderUniversalBody(opts)`: `resolveLive` (router
  real + requestAdapter) → carga el módulo de la ruta top → corre su
  `page.data.ts` loader si `meta.dataPath` → compone layouts
  (`meta.layouts`, `children: UIResult`) → reconciler con el mismo
  idMap/idPrefix que el cliente → serializa. Devuelve
  `{body, nav, data}`; el caller envuelve con `documentShell` de kit
  (`adapters/kit-ssr.ts`, `createUniversalSsrHandler`) y añade
  `elur-nav-state` + `elur-data` (cuando hay loader).
- Solo se serializa la pantalla **top** del stack (semántica SPA: las
  pantallas previas se recrean lazy al pop). El nav payload lleva el
  stack completo.
- `resolveLive` hace `resetEntryCounter()` antes de resolver →
  `entry-1..N` deterministas por request. `commitNavigation` crea los
  entries en orden de stack (parent→top) — el replay del cliente
  regenera los mismos ids.

### Hidratación (`src/backends/web/hydrate.ts`)

- `hydrateUniversal`: lee `elur-nav-state`/`elur-data` del documento,
  `resetEntryCounter()`, crea router + history adapter en modo hydrate
  (`replaceState` durante el replay, `endHydration()` después) y
  `createScreenHost` — cuyo reconciler re-corre el MISMO IR.
- El entry cliente se genera con `elur gen-ssr-client --app <dir>`
  (`cli/gen-ssr-client.mjs`): mismo `scanRoutes` que el handler →
  `RouteRecord[]` con `component: () => import("<literal>")` (el
  bundler code-splittea) + `layoutImporters` claveado por los paths de
  `meta.layouts`. Sin tabla manual que desincronizar.
- El aplicador hidratante **adopta** cada nodo por
  `[data-elur-id="N"]` en vez de crearlo. Invariante: el servidor y el
  cliente corren la MISMA secuencia de ops (shell primero, luego
  reconciler con `idPrefix = entry.id + ":"`), así que los ids
  coinciden 1:1. Si un nodo no existe en el HTML (mismatch SSR),
  degrada a `createElement` — funciona pero sin adopción.
- `update-*`/`insert-child`/`attach-event` se aplican idempotente sobre
  el DOM adoptado: signals quedan re-suscritos y handlers enlazados.
- `elur-data` pasa al screen host como `ctx.data` — el factory recibe
  la MISMA data del loader que en servidor → signals con valores
  idénticos → cero actualizaciones en la hidratación.
- El screen host compone los `meta.layouts` del record (de dentro hacia
  fuera, mismo orden que `renderUniversalBody`) para que el árbol —y
  por tanto los ids— sea idéntico al del SSR. `importer` es una
  capacidad inyectada por el host: el bundle del router es código
  embebido y no puede usar `import()` dinámico (en web lo genera el
  codegen del cliente; en nativo será un registry estático). Sin
  `importer` y con `meta.layouts` no vacío, `renderEntry` falla
  explícito.
- Shell tabs: `materializeShell` adopta el `<nav data-elur-tabbar>`
  servido y solo enlaza los `__elur_tab:*` handlers.

### Scroll restoration (`src/adapters/web-history.ts`)

- El scroll del entry vivo se guarda continuamente en `history.state`
  (listener `scroll` pasivo, throttled por rAF): `scrollY` de window +
  `scrollTop` de cada `[data-elur-scroll]` claveado por su
  `data-elur-id` — cubre las listas virtualizadas.
- En `popstate` se restaura el scroll del entry destino tras el commit
  del router (rAF, cuando el DOM ya está detach→attach).
- El backend DOM marca `scroll-view` con `data-elur-scroll` (paridad
  con el serializador SSR).

### Server actions (kit 2.5)

- `createUniversalSsrHandler` corre `scanActions(appDir)` y atiende
  `POST /__elur-js/actions` con el `handleActionRequest` de kit —
  mismo endpoint y protocolo: JSON `{name,page,args}`, form
  progressive-enhancement, CSRF `verifyOrigin`, body limit 1MB,
  `ActionFailure` via cookie `__elur_js_action_error`, invalidación ISR
  (`defineAction` → tags/paths → `defaultInvalidator`).
- El resolver replica el de kit (`runtime/handler.ts`): el `page` scope
  se resuelve a patrón vía `matchRoute` (`/items/7` → `/items/:id`) y
  el `actionPath` se importa con el `importer` del handler.
- `<script id="elur-actions">` publica los nombres por página (sin
  paths — solo el mapa página → nombre, como kit).
- Cliente: `callAction` de `@elurjs/kit/action` (subpath — el index de
  kit arrastra deps de build que no bundlean en browser).

### Convivencia `ui``/`html`` (delegación a kit)

- Kit 2.5 define `ElurKitIntegration` (hooks `config`/`routes`/
  `request`/`render`/`build`), pero solo el CLI invoca `config`/
  `routes`/`build` — los hooks de request/render **no están cableados
  al pipeline HTTP** (ningún call site en el handler). La convivencia
  real va por detección + delegación, no por ese hook.
- `renderUniversalBody` hace un **probe sin data**: llama
  `mod.default(ctx)` — si el retorno no es UIResult (`document.root
  .type` — ElurTemplate lleva `__isElurTemplate`) → `{kind:"kit"}` y el
  handler delega a `renderPage` de kit con `matchRoute` (loaders,
  layouts, `generateMetadata`, `status`, `res.response` passthrough,
  cookie de action). El probe corre antes del loader universal para no
  duplicar `page.data.ts` en páginas kit (kit las re-corre dentro de
  su renderPage). Una factory universal que exige `data` y lanza en el
  probe se reintenta tras el loader.
- Cliente: `createScreenHost` acepta `onDelegate(entry)` — un factory
  que no devuelve UIResult no produce instancia; en web hydrate lo
  cablea a `location.assign(url)` (navegación de documento al SSR de
  kit), no-op durante el replay inicial. Nativo la ignora (o web-view).
- Layout dual: un `layout.ts` puede recibir `children: UIResult |
  ElurTemplate` — discriminar por `__isElurTemplate` y devolver el tipo
  que cada pipeline espera (`ui`` vs `html``).
- `host.settled()`: `router.push` no espera al `sync()` async — la
  hidratación espera los `renderEntry` en vuelo antes de `flushSync`
  (cierra una raza donde el contenido llegaba después del flush).

### Streaming SSR (`loading.ts` → boundary `elur-stream-*`)

- `route.loadingPath` (kit `scanRoutes`) + `streaming !== false` →
  respuesta chunked: chunk 1 = `documentShell` con
  `<div id="elur-stream-XXXX">` conteniendo el loading fallback +
  `elur-data` `{__elur_js_streaming:true}`; chunk final =
  `<template id="…-tpl">` con el árbol universal real (shell+layout+
  página con sus `data-elur-id`) + `elur-nav-state` + `elur-data` del
  loader + script que swapea el boundary y dispara `elur:rendered`
  (mismo contrato que `buildResolvedChunk` de kit).
- El loading module puede ser `ui`` (→ `renderUIResultFragment`:
  reconciler + aplicador sin router/shell — el boundary lo reemplaza
  entero, sus ids son irrelevantes) o `html`` (→ `renderToString`
  de kit).
- Hidratación tras streaming sin cambios: `clientEntry` es
  `type="module"` (diferido) → el navegador lo ejecuta cuando el
  documento termina de parsear = stream ya cerrado = swap ya aplicado.
  El `<script type="application/json">` clonado desde template es
  inerte pero legible por id (el parser no lo re-ejecuta).
- Mid-stream: `redirect` → `<script>location.href=…`; `kind:"kit"` →
  `renderPage` completo y `extractAppBody` como chunk; error → notice
  inline + `console.error`. `request.signal` abort → `controller.close`.
- `elur-data` duplicado a propósito: el shell lleva el marcador
  streaming; el template lleva el real. `getElementById` resuelve el
  primero en orden de documento = el del boundary (dentro de `#app`,
  antes que el del shell tras `</div>`).

### Codegen params (`cli/gen-route-types.mjs`, `elur gen-route-types`)

- `scanRoutes` de kit → `ElurRouteParamsMap` por path:
  `/items/:id` → `{id: string}`; `/blog/:slug*` → `{slug: string[]}`;
  catch-all opcional → `string[]` opcional; estáticas →
  `Record<string, never>`. Salida `.elur/routes.d.ts` — los factories
  tipan `ctx.params` sin cast.

## Invariantes

1. `data-elur-id` = id numérico del Display List — estable servidor↔
   cliente SOLO si ambos corren la misma secuencia de ops con el mismo
   idMap/idPrefix. Cualquier divergencia rompe la adopción (degrada a
   create — funcional pero sin hidratación real).
2. `entry-N` deterministico: `resetEntryCounter()` por request +
   creación parent→top. Requests concurrentes comparten el contador
   global — el invariante se sostiene porque el stack se materializa
   completo en la sección síncrona antes del primer await.
3. El nav payload viaja en `<script type="application/json"
   id="elur-nav-state">` dentro del body; `elur-data` solo si hay
   loader (kit `documentShell` lo omite si `data === undefined`).
4. DOM-free en `src/ssr/` — el aplicador corre también en QuickJS/
   Hermes (parity `tests/parity/ssr-html.js`).

## Alternativas descartadas

- **Delegar el body a `renderToString` de kit**: exigiría escribir las
  páginas en `html`` (no universal) o traducir IR→html`` — doble
  representación y se pierde el reconciler como fuente única.
- **Duplicar el handler unificado de kit** (logging, ISR, middleware,
  streaming): código servidor ajeno a la semántica universal — la
  integración correcta es componer `renderUniversalBody` con el shell
  de kit y dejar el resto del pipeline a kit.
- **Hidratación a nivel de elemento** (estilo islands de kit):
  requiere una convención de componentes; el reconciler ya emite todo
  el árbol — adoptar por id es más simple y cubre toda la página.

## Verificación

- `tests/unit/test-ssr-render.test.ts`: HTML semántico, data-elur-id,
  rutas dinámicas + stack sintético, loaders (data→factory), layouts
  (`children: UIResult`), repeat/scroll-view, redirect 302, not-found.
- `tests/unit/test-hydration-universal.test.ts`: MutationObserver —
  **0 nodos añadidos/eliminados** durante la hidratación; evento
  enlazado (`press` → handler → signal → update-text); fallback
  client-side sin nav-state.
- `tests/unit/test-kit-ssr-universal.test.ts`: app dir real + kit
  `scanRoutes` + `createUniversalSsrHandler` → HTTP 200 con HTML
  semántico + nav-state; ruta dinámica; 404; server actions; página
  `html`` delegada a `renderPage`; streaming (boundary + swap chunk
  con nav-state) y `streaming:false` buffered.
- Live (`examples/ssr`, bun :3417, 2026-09-11): `/slow` primer byte
  ~16 ms con loading `Cargando /slow…`, total ~920 ms (loader 900 ms)
  con swap chunk; jsdom post-swap → hidratación **0 mutaciones**.
- `tests/parity/ssr-html.js`: misma secuencia de ops → mismo HTML en
  QuickJS-ng y Hermes V1 (864 B, byte-exacto).
- Actions e2e en `test-kit-ssr-universal.test.ts` + demo viva
  (`examples/ssr/`): `POST /__elur-js/actions` → `{"items":[…]}`;
  `vi.mock` parcial de `scanActions` en el test (kit importa `.ts` con
  `import()` nativo — en vitest/node_modules no pasa por el pipeline;
  en bun/producción funciona directo).
- Convivencia: `/kit` en el fixture devuelve ElurTemplate → la respuesta
  lleva markers de kit (`elur:app:start`, `<title data-elur-head>`),
  sin `data-elur-id` ni `elur-nav-state`. En `test-screen-host`: factory
  no-UIResult → `onDelegate` llamado con la entry, sin instancia.
