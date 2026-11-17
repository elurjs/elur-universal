# ADR-0202 — `NodeRef` real en `ui` y `measureInWindow` web

Fecha: 2026-11-13 · Estado: aceptado

## Contexto

`createNodeRef()` existía desde octubre, pero dos piezas no cerraban:

1. `ui` trataba el objeto `ref` como un valor con signals anidadas y lo
   convertía en `{kind:"signal"}`; el reconciler nunca veía `_bind` y
   `ref.current` quedaba `null`.
2. El reconciliador es DOM-free y solo pasaba `{numericId, emit}` al
   `_bind`; ningún backend aportaba el elemento real, así que
   `measureInWindow()` devolvía `0×0` incluso en web.

## Decisión

### `ui`

`setAttr` trata `ref` como prop estructural: lo escribe tal cual en
`node.props.ref` (no pasa por `bindValue` ni por `hasNestedSignal`). El
reconciler ya sabía detectarlo con `isNodeRef`.

### Resolver backend → NodeRef

- `runtime/environment.ts` expone `setNodeElementResolver` /
  `clearNodeElementResolver` (último aplicador gana) y
  `refreshNodeRefs()`.
- El aplicador web instala un resolver `id → elementMap.get(id)` en
  `renderIR` y `createWebApplier`; tras `flushSync()` llama
  `refreshNodeRefs()`, que re-resuelve los refs pendientes.
- `_bind` guarda el binding y, si no trae `element`, resuelve por id;
  `_refresh` actualiza `current`/`element` cuando el elemento ya existe
  (el reconciler emite `create-node` antes del flush).
- `measureInWindow()` intenta `_refresh` antes de leer
  `getBoundingClientRect`; sin elemento sigue devolviendo `0×0` (nativo
  pendiente de host measure).

## Alternativas descartadas

- **Añadir `element` al binding en el reconciler** — rompe DOM-free y
  obliga a conocer el backend en la Capa 3.
- **Medir por op `layout`** — solo geometría Yoga, no coordenadas de
  viewport/scroll ni el rect real del DOM.
- **Un getter global por app** — el resolver por aplicador mantiene el
  contrato y el clear por identidad.

## Consecuencias

- `ref` funciona en templates `ui` y `measureInWindow()` es real en
  web (jsdom/Playwright).
- Android/Linux exponen `current`/`focus`/`scrollTo`; para
  `measureInWindow` falta un comando de medida del host (P1.6 restante).
- `renderIR`/`createWebApplier` deben llamar `refreshNodeRefs()` tras
  cada flush que materialice elementos nuevos.

## Verificación

- `tests/unit/test-node-ref.test.ts` — `current` ligado, rect real
  (mock `getBoundingClientRect`), unmount a `null`.
- `bun run typecheck` y suite unitaria.
